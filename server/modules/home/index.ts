import type { FastifyInstance } from 'fastify';
import type { DashboardModule, ModuleContext } from '../../core/module.ts';
import { HttpError, badRequest, noContent, notFound, parseId, requireAdmin, requireUser } from '../../core/http.ts';
import { toLocal } from '../../core/recurrence.ts';
import { ShellyClient, ShellyError, type CoverState, type ShellyAction, type ShellyFetch, type ShellyStatus } from './shelly.ts';

/**
 * Seite „Zuhause“: Garagentor, Leinwand und Schalter/Steckdosen über Shellys im Heimnetz.
 * Die Geräte pflegen Admins im Dashboard (Tabelle home_devices), Zugangsdaten nur SHELLY_USER/SHELLY_PASSWORD.
 * Garagentor optional mit „abends schließen“: zur eingestellten Uhrzeit prüfen und, wenn offen, schließen.
 */

export type DeviceKind = 'switch' | 'cover' | 'garage';

export interface HomeDevice {
  id: number;
  name: string;
  kind: DeviceKind;
  host: string;
  channel: number;
  sensorHost: string | null;
  sensorInput: number | null;
  sensorInvert: boolean;
  /** „HH:MM“ oder null */
  autoClose: string | null;
  /** Gerät erreichbar? */
  online: boolean;
  /** Fehlertext für die Anzeige (ohne Zugangsdaten) */
  error: string | null;
  /** Schalter: an/aus und Leistung in W (falls der Shelly misst) */
  on: boolean | null;
  power: number | null;
  /** Leinwand */
  cover: { state: CoverState; position: number | null } | null;
  /** Garagentor: laut Sensor (null ohne Sensor oder nicht erreichbar) */
  garage: 'open' | 'closed' | null;
}

export interface HomeData {
  devices: HomeDevice[];
}

/** Payload des internen Ereignisses „garage“ (für die Benachrichtigungen) */
export interface GarageEvent {
  name: string;
  /** Eingestellte Uhrzeit „HH:MM“ */
  time: string;
  result: 'closed' | 'still-open' | 'unreachable';
}

interface Row {
  id: number;
  name: string;
  kind: DeviceKind;
  host: string;
  channel: number;
  sensor_host: string | null;
  sensor_input: number | null;
  sensor_invert: number;
  auto_close: string | null;
  sort: number;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOST = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/;
/** So lange nach der eingestellten Uhrzeit wird das Schließen noch versucht (z. B. nach einem Neustart) */
const AUTO_WINDOW_MIN = 30;
/** Nach dem Impuls so lange warten, bis das Tor zu sein sollte */
export const VERIFY_MS = 60_000;

/** Für Tests: eigener Transport statt fetch */
const fetchers = new WeakMap<ModuleContext, ShellyFetch>();
export function useShellyFetch(ctx: ModuleContext, fetchFn: ShellyFetch): void {
  fetchers.set(ctx, fetchFn);
  clients.delete(ctx);
}

const clients = new WeakMap<ModuleContext, Map<string, ShellyClient>>();
function client(ctx: ModuleContext, host: string): ShellyClient {
  let map = clients.get(ctx);
  if (!map) clients.set(ctx, (map = new Map()));
  let c = map.get(host);
  if (!c) map.set(host, (c = new ShellyClient(host, ctx.config.shelly, fetchers.get(ctx))));
  return c;
}

const rows = (ctx: ModuleContext) => ctx.db.prepare('SELECT * FROM home_devices ORDER BY sort, id').all() as unknown as Row[];
const rowById = (ctx: ModuleContext, id: number) => ctx.db.prepare('SELECT * FROM home_devices WHERE id = ?').get(id) as Row | undefined;

const errorText = (err: unknown) => (err instanceof ShellyError ? err.message : 'Gerät ist nicht erreichbar.');

/** Status aller beteiligten Shellys, jeder Host nur einmal */
async function statuses(ctx: ModuleContext, list: Row[]): Promise<Map<string, ShellyStatus | Error>> {
  const hosts = new Set<string>();
  for (const r of list) {
    hosts.add(r.host);
    if (r.kind === 'garage' && r.sensor_host) hosts.add(r.sensor_host);
  }
  const out = new Map<string, ShellyStatus | Error>();
  await Promise.all(
    [...hosts].map(async (h) => {
      try {
        out.set(h, await client(ctx, h).status());
      } catch (err) {
        out.set(h, err instanceof Error ? err : new Error(String(err)));
      }
    }),
  );
  return out;
}

export function garageState(row: Pick<Row, 'host' | 'sensor_host' | 'sensor_input' | 'sensor_invert'>, all: Map<string, ShellyStatus | Error>): 'open' | 'closed' | null {
  if (row.sensor_input === null) return null;
  const s = all.get(row.sensor_host || row.host);
  if (!s || s instanceof Error) return null;
  const input = s.inputs.find((i) => i.id === row.sensor_input);
  if (!input) return null;
  // Standard: Eingang an = Reedkontakt geschlossen = Tor zu
  return input.on !== (row.sensor_invert === 1) ? 'closed' : 'open';
}

function view(row: Row, all: Map<string, ShellyStatus | Error>): HomeDevice {
  const s = all.get(row.host);
  const base: HomeDevice = {
    id: row.id,
    name: row.name,
    kind: row.kind,
    host: row.host,
    channel: row.channel,
    sensorHost: row.sensor_host,
    sensorInput: row.sensor_input,
    sensorInvert: row.sensor_invert === 1,
    autoClose: row.auto_close,
    online: !!s && !(s instanceof Error),
    error: s instanceof Error ? errorText(s) : null,
    on: null,
    power: null,
    cover: null,
    garage: null,
  };
  if (!s || s instanceof Error) {
    if (row.kind === 'garage') base.garage = garageState(row, all);
    return base;
  }
  if (row.kind === 'switch') {
    const sw = s.switches.find((x) => x.id === row.channel);
    if (!sw) return { ...base, error: `Kanal ${row.channel} gibt es an diesem Shelly nicht.` };
    return { ...base, on: sw.on, power: sw.power };
  }
  if (row.kind === 'cover') {
    const c = s.covers.find((x) => x.id === row.channel);
    if (!c) return { ...base, error: 'Der Shelly ist nicht im Rollladen-Modus.' };
    return { ...base, cover: { state: c.state, position: c.position } };
  }
  return { ...base, garage: garageState(row, all) };
}

async function load(ctx: ModuleContext): Promise<HomeData> {
  const list = rows(ctx);
  if (!list.length) return { devices: [] };
  const all = await statuses(ctx, list);
  return { devices: list.map((r) => view(r, all)) };
}

/** Garagentor: Zustand laut Sensor, frisch abgefragt */
async function readGarage(ctx: ModuleContext, row: Row): Promise<'open' | 'closed' | null> {
  const all = await statuses(ctx, [row]);
  const sensorStatus = all.get(row.sensor_host || row.host);
  if (sensorStatus instanceof Error) throw sensorStatus;
  return garageState(row, all);
}

/**
 * Abends schließen: jede Minute prüfen. Zur Uhrzeit (bis 30 min danach, falls der Container neu startete)
 * einmal am Tag den Sensor lesen; ist das Tor offen, Impuls geben und nach einer Minute nachsehen.
 */
export async function autoCloseTick(ctx: ModuleContext, verifyMs = VERIFY_MS): Promise<void> {
  const now = ctx.now();
  const local = toLocal(now.getTime(), ctx.config.timeZone);
  const garages = rows(ctx).filter((r) => r.kind === 'garage' && r.auto_close && TIME.test(r.auto_close) && r.sensor_input !== null);
  for (const row of garages) {
    const [h, m] = row.auto_close!.split(':').map(Number);
    const diff = local.minutes - (h * 60 + m);
    if (diff < 0 || diff > AUTO_WINDOW_MIN) continue;
    if (ctx.db.prepare('SELECT 1 FROM home_auto_log WHERE device_id = ? AND day = ?').get(row.id, local.date)) continue;
    const mark = (result: string) =>
      ctx.db.prepare('INSERT OR REPLACE INTO home_auto_log (device_id, day, result, at) VALUES (?, ?, ?, ?)').run(row.id, local.date, result, ctx.now().toISOString());
    const notify = (result: GarageEvent['result']) => ctx.bus?.emit('garage', { name: row.name, time: row.auto_close!, result } satisfies GarageEvent);

    let state: 'open' | 'closed' | null;
    try {
      state = await readGarage(ctx, row);
    } catch (err) {
      ctx.log?.warn({ device: row.id, err: errorText(err) }, 'Garagentor: Zustand nicht lesbar');
      // Bis zum Ende des Zeitfensters jede Minute erneut versuchen, dann Bescheid geben
      if (diff >= AUTO_WINDOW_MIN) {
        mark('unreachable');
        notify('unreachable');
      }
      continue;
    }
    if (state === 'closed') {
      mark('closed');
      ctx.log?.info({ device: row.id }, 'Garagentor: abends geprüft, ist zu');
      continue;
    }
    if (state === null) continue;
    // Offen → schließen. Sofort vermerken, damit es nie zwei Impulse gibt.
    mark('triggered');
    try {
      await client(ctx, row.host).run({ type: 'pulse', id: row.channel });
    } catch (err) {
      ctx.log?.warn({ device: row.id, err: errorText(err) }, 'Garagentor: Schließen fehlgeschlagen');
      notify('unreachable');
      continue;
    }
    ctx.log?.info({ device: row.id }, 'Garagentor: war offen, Schließen ausgelöst');
    ctx.audit.record({ actor: null, module: 'home', action: 'update', entityId: row.id, summary: `${row.name} war um ${row.auto_close} Uhr offen und wurde automatisch geschlossen` });
    void ctx.refresh();
    await new Promise((r) => setTimeout(r, verifyMs));
    let after: 'open' | 'closed' | null = null;
    try {
      after = await readGarage(ctx, row);
    } catch {
      after = null;
    }
    mark(after === 'closed' ? 'closed-auto' : 'still-open');
    notify(after === 'closed' ? 'closed' : 'still-open');
    void ctx.refresh();
  }
}

type Action = 'on' | 'off' | 'open' | 'close' | 'stop';
const VERB: Record<DeviceKind, Partial<Record<Action, string>>> = {
  switch: { on: 'eingeschaltet', off: 'ausgeschaltet' },
  cover: { open: 'hochgefahren', close: 'heruntergefahren', stop: 'angehalten' },
  garage: { open: 'geöffnet', close: 'geschlossen' },
};

function shellyAction(row: Row, action: Action): ShellyAction {
  if (row.kind === 'switch') return { type: 'switch', id: row.channel, on: action === 'on' };
  if (row.kind === 'cover') return { type: 'cover', id: row.channel, go: action as 'open' | 'close' | 'stop' };
  return { type: 'pulse', id: row.channel };
}

interface DeviceInput {
  name: string;
  kind: DeviceKind;
  host: string;
  channel: number;
  sensorHost: string | null;
  sensorInput: number | null;
  sensorInvert: boolean;
  autoClose: string | null;
}

function validDevice(body: unknown): DeviceInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 60) throw badRequest('Bitte einen Namen angeben (höchstens 60 Zeichen).');
  const kind = b.kind;
  if (kind !== 'switch' && kind !== 'cover' && kind !== 'garage') throw badRequest('Unbekannte Geräteart.');
  const host = typeof b.host === 'string' ? b.host.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
  if (!HOST.test(host)) throw badRequest('Bitte die IP-Adresse des Shelly angeben, z. B. 192.168.178.50.');
  const channel = Number(b.channel ?? 0);
  if (!Number.isInteger(channel) || channel < 0 || channel > 7) throw badRequest('Ungültiger Kanal.');
  if (kind !== 'garage') return { name, kind, host, channel, sensorHost: null, sensorInput: null, sensorInvert: false, autoClose: null };
  const sensorInput = b.sensorInput === null || b.sensorInput === undefined || b.sensorInput === '' ? null : Number(b.sensorInput);
  // Eingänge 0–3, Shelly Plus Add-on ab 100
  if (sensorInput !== null && (!Number.isInteger(sensorInput) || sensorInput < 0 || sensorInput > 255)) throw badRequest('Ungültiger Sensor-Eingang.');
  const sensorHostRaw = typeof b.sensorHost === 'string' ? b.sensorHost.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
  if (sensorHostRaw && !HOST.test(sensorHostRaw)) throw badRequest('Ungültige Adresse für den Sensor-Shelly.');
  const autoClose = typeof b.autoClose === 'string' && b.autoClose ? b.autoClose : null;
  if (autoClose !== null && !TIME.test(autoClose)) throw badRequest('Bitte eine gültige Uhrzeit angeben.');
  if (autoClose !== null && sensorInput === null) throw badRequest('Automatisch schließen geht nur mit Tor-Sensor (sonst weiß das Dashboard nicht, ob das Tor offen ist).');
  return {
    name,
    kind,
    host,
    channel,
    sensorHost: sensorHostRaw && sensorHostRaw !== host ? sensorHostRaw : null,
    sensorInput,
    sensorInvert: b.sensorInvert === true,
    autoClose,
  };
}

function routes(app: FastifyInstance, ctx: ModuleContext): void {
  const refreshSoon = () => {
    void ctx.refresh();
    // Leinwand und Tor brauchen etwas, bis sich der Zustand ändert
    const t = setTimeout(() => void ctx.refresh(), 1_500);
    t.unref?.();
  };

  app.post('/api/home/devices/:id/action', async (req) => {
    const user = requireUser(req);
    if (!user.home) throw new HttpError(403, 'Die Seite „Zuhause“ ist für dich nicht freigegeben.');
    const row = rowById(ctx, parseId((req.params as { id: string }).id));
    if (!row) throw notFound('Gerät');
    const action = ((req.body ?? {}) as { action?: string }).action as Action;
    const verb = VERB[row.kind][action];
    if (!verb) throw badRequest('Diese Aktion gibt es für das Gerät nicht.');
    if (row.kind === 'garage' && row.sensor_input !== null) {
      // Nur einen Impuls geben, wenn das Tor nicht schon so steht – sonst würde es in die falsche Richtung fahren
      const state = await readGarage(ctx, row).catch(() => null);
      if ((action === 'open' && state === 'open') || (action === 'close' && state === 'closed')) {
        refreshSoon();
        return { ok: true, changed: false };
      }
    }
    try {
      await client(ctx, row.host).run(shellyAction(row, action));
    } catch (err) {
      throw new HttpError(502, errorText(err));
    }
    ctx.audit.record({ actor: user, module: 'home', action: 'update', entityId: row.id, summary: `${user.name} hat ${row.name} ${verb}` });
    refreshSoon();
    return { ok: true, changed: true };
  });

  /** Einrichten: Shelly unter dieser Adresse fragen, was er kann (Kanäle, Eingänge, Rollladen-Modus) */
  app.post('/api/home/probe', async (req) => {
    requireAdmin(req);
    const host = String(((req.body ?? {}) as { host?: unknown }).host ?? '')
      .trim()
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '');
    if (!HOST.test(host)) throw badRequest('Bitte die IP-Adresse des Shelly angeben, z. B. 192.168.178.50.');
    const c = new ShellyClient(host, ctx.config.shelly, fetchers.get(ctx));
    try {
      const info = await c.identify();
      return { ...info, status: await c.status() };
    } catch (err) {
      throw new HttpError(502, errorText(err));
    }
  });

  app.post('/api/home/devices', async (req, reply) => {
    const user = requireAdmin(req);
    const d = validDevice(req.body);
    const at = ctx.now().toISOString();
    const sort = (ctx.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM home_devices').get() as { s: number }).s;
    const res = ctx.db
      .prepare(
        `INSERT INTO home_devices (name, kind, host, channel, sensor_host, sensor_input, sensor_invert, auto_close, sort, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(d.name, d.kind, d.host, d.channel, d.sensorHost, d.sensorInput, d.sensorInvert ? 1 : 0, d.autoClose, sort, user.id, at, user.id, at);
    const id = Number(res.lastInsertRowid);
    ctx.audit.record({ actor: user, module: 'home', action: 'create', entityId: id, summary: `${user.name} hat „${d.name}“ zu Zuhause hinzugefügt`, after: d });
    await ctx.refresh();
    return reply.code(201).send({ id });
  });

  app.put('/api/home/devices/:id', async (req) => {
    const user = requireAdmin(req);
    const id = parseId((req.params as { id: string }).id);
    const before = rowById(ctx, id);
    if (!before) throw notFound('Gerät');
    const d = validDevice(req.body);
    ctx.db
      .prepare(
        `UPDATE home_devices SET name = ?, kind = ?, host = ?, channel = ?, sensor_host = ?, sensor_input = ?, sensor_invert = ?, auto_close = ?,
         updated_by = ?, updated_at = ? WHERE id = ?`,
      )
      .run(d.name, d.kind, d.host, d.channel, d.sensorHost, d.sensorInput, d.sensorInvert ? 1 : 0, d.autoClose, user.id, ctx.now().toISOString(), id);
    ctx.audit.record({ actor: user, module: 'home', action: 'update', entityId: id, summary: `${user.name} hat „${d.name}“ geändert`, before, after: d });
    await ctx.refresh();
    return { id };
  });

  app.delete('/api/home/devices/:id', async (req, reply) => {
    const user = requireAdmin(req);
    const id = parseId((req.params as { id: string }).id);
    const before = rowById(ctx, id);
    if (!before) throw notFound('Gerät');
    ctx.db.prepare('DELETE FROM home_devices WHERE id = ?').run(id);
    ctx.audit.record({ actor: user, module: 'home', action: 'delete', entityId: id, summary: `${user.name} hat „${before.name}“ aus Zuhause entfernt`, before });
    await ctx.refresh();
    return noContent(reply);
  });
}

export const homeModule: DashboardModule<HomeData> = {
  id: 'home',
  title: 'Zuhause',
  // Eltern immer, andere nur, wenn freigegeben (Familie → Person → „Zuhause“); ohne Anmeldung nie
  visibleTo: (user) => user?.home === true,
  intervalMs: 5_000,
  staleAfterMs: 60_000,
  load,
  routes,
  start: (ctx) => {
    let running = false;
    const timer = setInterval(() => {
      if (running) return;
      running = true;
      autoCloseTick(ctx)
        .catch((err) => ctx.log?.warn({ err: err instanceof Error ? err.message : String(err) }, 'Garagentor: Fehler beim abendlichen Schließen'))
        .finally(() => (running = false));
    }, 60_000);
    timer.unref();
    return () => clearInterval(timer);
  },
};
