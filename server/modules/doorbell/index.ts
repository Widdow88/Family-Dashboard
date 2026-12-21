import { mkdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ModuleError, type DashboardModule, type ModuleContext } from '../../core/module.ts';
import { notFound } from '../../core/http.ts';
import { SnapshotCamera } from './camera.ts';
import { RING_EVENTS, TwoNClient, isRing, pickResolution, type CameraCaps, type Requester } from './twon.ts';

/**
 * Türklingel (2N IP Verso): lauscht im Heimnetz auf das Klingeln, macht sofort ein Bild – mit einer
 * eigenen Kamera (DOORBELL_CAMERA_*, z. B. Reolink), sonst mit der Kamera der Klingel –, merkt sich die
 * letzten Besuche und meldet sie an die Erinnerungen (ntfy).
 */

export interface Ring {
  id: number;
  /** Zeitpunkt (ISO) */
  at: string;
  photo: boolean;
}

export interface DoorbellData {
  rings: Ring[];
}

/** Payload des internen Ereignisses „doorbell“ */
export interface RingEvent {
  id: number;
  at: Date;
  photo: Buffer | null;
}

/** Mehrfaches Drücken bzw. Taste + Anruf zählen als ein Klingeln */
export const RING_DEDUP_MS = 30_000;
/** So viele Besuche (mit Bild) werden aufgehoben */
const KEEP = 50;
const SHOW = 12;
const PULL_SECONDS = 20;

const dirOf = (ctx: ModuleContext) => join(ctx.config.dataDir, 'doorbell');

interface Listener {
  connected: boolean;
  error: string | null;
}

const listeners = new WeakMap<ModuleContext, Listener>();
/** Für Tests: eigener Transport statt node:http */
const requesters = new WeakMap<ModuleContext, Requester>();
export function useRequester(ctx: ModuleContext, requester: Requester): void {
  requesters.set(ctx, requester);
}

function clientFor(ctx: ModuleContext): TwoNClient {
  const { url, user, password } = ctx.config.doorbell;
  return new TwoNClient(url, user, password, requesters.get(ctx));
}

function listRings(ctx: ModuleContext): Ring[] {
  return (ctx.db.prepare('SELECT id, at, photo FROM doorbell_rings ORDER BY at DESC, id DESC LIMIT ?').all(SHOW) as Record<string, unknown>[]).map((r) => ({
    id: Number(r.id),
    at: String(r.at),
    photo: Number(r.photo) === 1,
  }));
}

/** Klingeln speichern (mit Bild, wenn es eins gibt), alte Einträge aufräumen, Erinnerungen anstoßen. */
export async function recordRing(ctx: ModuleContext, at: Date, photo: Buffer | null): Promise<Ring> {
  const res = ctx.db.prepare('INSERT INTO doorbell_rings (at, photo) VALUES (?, ?)').run(at.toISOString(), photo ? 1 : 0);
  const id = Number(res.lastInsertRowid);
  if (photo) {
    try {
      mkdirSync(dirOf(ctx), { recursive: true });
      await writeFile(join(dirOf(ctx), `${id}.jpg`), photo);
    } catch (err) {
      ctx.log?.warn({ err: err instanceof Error ? err.message : String(err) }, 'Türklingel: Bild nicht gespeichert');
      ctx.db.prepare('UPDATE doorbell_rings SET photo = 0 WHERE id = ?').run(id);
    }
  }
  const old = ctx.db.prepare('SELECT id FROM doorbell_rings ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?').all(KEEP) as { id: number }[];
  for (const o of old) {
    ctx.db.prepare('DELETE FROM doorbell_rings WHERE id = ?').run(o.id);
    await rm(join(dirOf(ctx), `${o.id}.jpg`), { force: true }).catch(() => {});
  }
  ctx.bus?.emit('doorbell', { id, at, photo } satisfies RingEvent);
  await ctx.refresh();
  return { id, at: at.toISOString(), photo: photo !== null };
}

/**
 * Lauscht dauerhaft auf Ereignisse der Klingel (Abo + Long-Polling, wie die 2N-Integration für Home Assistant).
 * Bei Fehlern: kurz warten und neu verbinden (5 s, verdoppelt bis höchstens 60 s).
 */
export function startListener(ctx: ModuleContext, opts: { minBackoffMs?: number } = {}): () => void {
  const state: Listener = { connected: false, error: null };
  listeners.set(ctx, state);
  const abort = new AbortController();
  const client = clientFor(ctx);
  let caps: CameraCaps | null = null;
  let lastRing = 0;
  const minBackoff = opts.minBackoffMs ?? 5_000;

  const setState = (connected: boolean, error: string | null) => {
    const changed = state.connected !== connected || state.error !== error;
    state.connected = connected;
    state.error = error;
    if (changed) void ctx.refresh();
  };

  const cam = ctx.config.doorbell.camera;
  const camera = cam.host ? new SnapshotCamera(cam, requesters.get(ctx)) : null;

  const takePhoto = async (): Promise<Buffer | null> => {
    if (camera) {
      try {
        const started = Date.now();
        const photo = await camera.snapshot();
        ctx.log?.info({ ms: Date.now() - started, bytes: photo.length }, 'Türklingel: Bild von der Kamera');
        return photo;
      } catch (err) {
        ctx.log?.warn({ err: err instanceof Error ? err.message : String(err) }, 'Türklingel: kein Bild von der Kamera');
        return null;
      }
    }
    try {
      caps ??= await client.cameraCaps();
      const { width, height } = pickResolution(caps);
      return await client.snapshot(width, height, caps.sources.includes('internal') ? 'internal' : undefined);
    } catch (err) {
      ctx.log?.warn({ err: err instanceof Error ? err.message : String(err) }, 'Türklingel: kein Kamerabild');
      return null;
    }
  };

  const loop = async () => {
    let backoff = minBackoff;
    while (!abort.signal.aborted) {
      let id: number | null = null;
      try {
        const known = await client.logCaps();
        const filter = known.length ? RING_EVENTS.filter((e) => known.includes(e)) : RING_EVENTS;
        id = await client.subscribe(filter.length ? filter : RING_EVENTS);
        setState(true, null);
        ctx.log?.info({ events: filter.length ? filter : RING_EVENTS }, 'Türklingel: verbunden, warte aufs Klingeln');
        backoff = minBackoff;
        while (!abort.signal.aborted) {
          const events = await client.pull(id, PULL_SECONDS, abort.signal);
          for (const e of events) ctx.log?.info({ event: e.event, params: e.params ?? {} }, 'Türklingel: Ereignis');
          if (!events.some(isRing)) continue;
          const now = ctx.now();
          if (now.getTime() - lastRing < RING_DEDUP_MS) continue;
          lastRing = now.getTime();
          ctx.log?.info({}, 'Türklingel: es klingelt');
          await recordRing(ctx, now, await takePhoto());
        }
      } catch (err) {
        if (abort.signal.aborted) break;
        const message = err instanceof Error ? err.message : String(err);
        ctx.log?.warn({ err: message }, 'Türklingel: Verbindung unterbrochen');
        setState(false, message.startsWith('Türklingel') || message.startsWith('Anmeldung') || message.startsWith('Dem Benutzer') ? message : 'Türklingel ist nicht erreichbar.');
        if (id !== null) await client.unsubscribe(id);
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, backoff);
          t.unref?.();
          abort.signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
        });
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
  };
  void loop();
  return () => abort.abort();
}

export const doorbellModule: DashboardModule<DoorbellData> = {
  id: 'doorbell',
  title: 'Haustür',
  intervalMs: 5 * 60_000,
  // Daten ändern sich nur beim Klingeln; nie als „veraltet“ markieren
  staleAfterMs: Number.POSITIVE_INFINITY,
  isConfigured: (ctx) =>
    ctx.config.doorbell.url && ctx.config.doorbell.user && ctx.config.doorbell.password
      ? true
      : 'Für die Türklingel DOORBELL_HOST, DOORBELL_USER und DOORBELL_PASSWORD eintragen.',
  load: (ctx) => {
    const listener = listeners.get(ctx);
    if (listener && !listener.connected && listener.error) throw new ModuleError(listener.error);
    return { rings: listRings(ctx) };
  },
  start: (ctx) => startListener(ctx),
  routes: (app, ctx) => {
    app.get('/api/doorbell/:id', async (req, reply) => {
      const id = Number(String((req.params as { id: string }).id).replace(/\.jpg$/, ''));
      if (!Number.isInteger(id) || id < 1) throw notFound('Bild');
      const row = ctx.db.prepare('SELECT photo FROM doorbell_rings WHERE id = ?').get(id) as { photo: number } | undefined;
      if (!row?.photo) throw notFound('Bild');
      const data = await readFile(join(dirOf(ctx), `${id}.jpg`)).catch(() => null);
      if (!data) throw notFound('Bild');
      return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=86400').send(data);
    });
  },
};
