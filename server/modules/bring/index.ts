import { randomUUID } from 'node:crypto';
import type { DashboardModule, ModuleContext } from '../../core/module.ts';
import { HttpError, requireUser } from '../../core/http.ts';
import { textField, type PersonRef } from '../../core/records.ts';
import { BringClient, BringError, type BringItem } from './client.ts';

export interface ShoppingItem {
  uuid: string;
  name: string;
  spec: string;
  /** Nur bei Artikeln, die über das Dashboard eingetragen wurden */
  addedBy: PersonRef | null;
  addedAt: string | null;
}

export interface ShoppingData {
  listName: string;
  items: ShoppingItem[];
  /** „Zuletzt gekauft“ – zum schnellen Wieder-Hinzufügen */
  recently: { name: string; spec: string }[];
}

const RECENTLY_SHOWN = 12;

let shared: { key: string; client: BringClient; list: { uuid: string; name: string } | null } | null = null;

function state(ctx: ModuleContext) {
  const { email, password, list } = ctx.config.bring;
  const key = `${email}\u0000${password}\u0000${list}`;
  if (!shared || shared.key !== key) shared = { key, client: new BringClient({ email, password }), list: null };
  return shared;
}

/** Liste einmal ermitteln (Name aus BRING_LIST, sonst Standardliste) und merken. */
async function listOf(ctx: ModuleContext): Promise<{ client: BringClient; list: { uuid: string; name: string } }> {
  const s = state(ctx);
  if (!s.list) {
    const lists = await s.client.lists();
    const wanted = ctx.config.bring.list.toLowerCase();
    const found = wanted ? lists.find((l) => l.name.toLowerCase() === wanted) : lists.find((l) => l.uuid === s.client.defaultListUuid) ?? lists[0];
    if (!found) throw new BringError(wanted ? `Keine Bring!-Liste „${ctx.config.bring.list}“ gefunden.` : 'Im Bring!-Konto gibt es keine Liste.');
    s.list = found;
  }
  return { client: s.client, list: s.list };
}

export function buildShopping(listName: string, purchase: BringItem[], recently: BringItem[], authors: Map<string, { at: string; by: PersonRef | null }>): ShoppingData {
  const onList = new Set(purchase.map((i) => i.name.toLowerCase()));
  return {
    listName,
    items: purchase.map((i) => {
      const a = i.uuid ? authors.get(i.uuid) : undefined;
      return { uuid: i.uuid, name: i.name, spec: i.spec, addedBy: a?.by ?? null, addedAt: a?.at ?? null };
    }),
    recently: recently
      .filter((i) => !onList.has(i.name.toLowerCase()))
      .slice(0, RECENTLY_SHOWN)
      .map((i) => ({ name: i.name, spec: i.spec })),
  };
}

function authorsFor(ctx: ModuleContext, listUuid: string) {
  const rows = ctx.db
    .prepare(
      `SELECT b.uuid, b.added_at, u.id AS user_id, u.name AS user_name, u.color AS user_color
       FROM bring_items b LEFT JOIN users u ON u.id = b.added_by WHERE b.list_uuid = ?`,
    )
    .all(listUuid) as Record<string, unknown>[];
  return new Map(
    rows.map((r) => [
      String(r.uuid),
      { at: String(r.added_at), by: r.user_id != null ? { id: Number(r.user_id), name: String(r.user_name), color: String(r.user_color) } : null },
    ]),
  );
}

/** Fehler von Bring! als verständliche Meldung an die Oberfläche (502 = Fremddienst). */
async function viaBring<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BringError) throw new HttpError(502, err.message);
    throw err;
  }
}

export const bringModule: DashboardModule<ShoppingData> = {
  id: 'bring',
  title: 'Einkaufsliste',
  intervalMs: 60_000,
  staleAfterMs: 10 * 60_000,
  isConfigured: (ctx) => (ctx.config.bring.email && ctx.config.bring.password ? true : 'Bring!-Zugang fehlt: BRING_EMAIL und BRING_PASSWORD einstellen.'),
  load: async (ctx) => {
    const { client, list } = await listOf(ctx);
    const { purchase, recently } = await client.items(list.uuid);
    // Alte Autoren-Einträge aufräumen (Artikel, die es nicht mehr gibt und älter als 30 Tage sind)
    const cutoff = new Date(ctx.now().getTime() - 30 * 86_400_000).toISOString();
    ctx.db.prepare('DELETE FROM bring_items WHERE added_at < ?').run(cutoff);
    return buildShopping(list.name, purchase, recently, authorsFor(ctx, list.uuid));
  },
  routes: (app, ctx) => {
    const configured = () => {
      if (!ctx.config.bring.email || !ctx.config.bring.password) throw new HttpError(409, 'Bring! ist nicht eingerichtet.');
    };

    // Artikel auf die Liste setzen
    app.post('/api/bring/items', async (req, reply) => {
      const actor = requireUser(req);
      configured();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const name = textField(body.name, 'Artikel', { max: 60 })!;
      const spec = textField(body.spec, 'Angabe', { max: 60, required: false }) ?? '';
      const uuid = randomUUID();
      const { client, list } = await viaBring(() => listOf(ctx));
      await viaBring(() => client.change(list.uuid, [{ name, spec, uuid, operation: 'TO_PURCHASE' }]));
      ctx.db
        .prepare('INSERT OR REPLACE INTO bring_items (uuid, list_uuid, name, added_at, added_by) VALUES (?, ?, ?, ?, ?)')
        .run(uuid, list.uuid, name, ctx.now().toISOString(), actor.id);
      ctx.audit.record({
        actor,
        module: 'bring',
        action: 'create',
        summary: `${actor.name} hat „${spec ? `${name} (${spec})` : name}“ auf die Einkaufsliste gesetzt`,
        after: { name, spec },
      });
      await ctx.refresh();
      return reply.code(201).send({ uuid });
    });

    // Abhaken (gekauft) bzw. zurück auf die Liste
    app.post('/api/bring/items/done', async (req) => {
      const actor = requireUser(req);
      configured();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const name = textField(body.name, 'Artikel', { max: 200 })!;
      const uuid = typeof body.uuid === 'string' ? body.uuid.slice(0, 64) : '';
      const spec = typeof body.spec === 'string' ? body.spec.slice(0, 60) : '';
      const done = body.done !== false;
      const { client, list } = await viaBring(() => listOf(ctx));
      await viaBring(() => client.change(list.uuid, [{ name, spec, uuid, operation: done ? 'TO_RECENTLY' : 'TO_PURCHASE' }]));
      ctx.audit.record({
        actor,
        module: 'bring',
        action: 'update',
        summary: done ? `${actor.name} hat „${name}“ eingekauft` : `${actor.name} hat „${name}“ wieder auf die Einkaufsliste gesetzt`,
      });
      await ctx.refresh();
      return { done };
    });
  },
};
