import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from './module.ts';
import { transaction } from '../db/database.ts';
import { noContent, notFound, parseId, requireUser } from './http.ts';

type SqlValue = string | number | null;

export interface PersonRef {
  id: number;
  name: string;
  color: string;
}

/** Wer hat den Eintrag angelegt / zuletzt geändert? Wird in jeder Kachel angezeigt. */
export interface RecordMeta {
  createdAt: string;
  createdBy: PersonRef | null;
  updatedAt: string;
  updatedBy: PersonRef | null;
}

/**
 * SELECT-Teil, der Autor-Infos zu einer Tabelle (Alias t) dazuholt.
 * `people` holt weitere Personen-Spalten dazu, z. B. { assignee: 'assignee_id' }
 * → assignee_name / assignee_color.
 */
export function selectWithAuthors(table: string, extra = '', people: Record<string, string> = {}): string {
  const entries = Object.entries(people);
  const columns = entries.map(([alias]) => `, p_${alias}.name AS ${alias}_name, p_${alias}.color AS ${alias}_color`).join('');
  const joins = entries.map(([alias, column]) => `LEFT JOIN users p_${alias} ON p_${alias}.id = t.${column}`).join('\n    ');
  return `SELECT t.*,
      cu.name AS created_by_name, cu.color AS created_by_color,
      uu.name AS updated_by_name, uu.color AS updated_by_color${columns}
    FROM ${table} t
    LEFT JOIN users cu ON cu.id = t.created_by
    LEFT JOIN users uu ON uu.id = t.updated_by
    ${joins}
    ${extra}`;
}

/** Person aus den Spalten <prefix>_name / <prefix>_color und der ID-Spalte. */
export function readPerson(row: Record<string, unknown>, idColumn: string, prefix: string): PersonRef | null {
  const id = row[idColumn];
  const name = row[`${prefix}_name`];
  return id != null && name != null ? { id: Number(id), name: String(name), color: String(row[`${prefix}_color`]) } : null;
}

export function readMeta(row: Record<string, unknown>): RecordMeta {
  const person = (id: unknown, name: unknown, color: unknown): PersonRef | null =>
    id != null && name != null ? { id: Number(id), name: String(name), color: String(color) } : null;
  return {
    createdAt: String(row.created_at),
    createdBy: person(row.created_by, row.created_by_name, row.created_by_color),
    updatedAt: String(row.updated_at),
    updatedBy: person(row.updated_by, row.updated_by_name, row.updated_by_color),
  };
}

export interface CrudOptions {
  /** Modul-ID, zugleich URL-Pfad: /api/<module> */
  module: string;
  table: string;
  /** Prüft die Eingabe und liefert die zu speichernden Spalten. Bei PATCH ist `existing` gesetzt. */
  validate: (body: Record<string, unknown>, existing: Record<string, unknown> | null) => Record<string, SqlValue>;
  /** Kurzbeschreibung für das Protokoll, z. B. der Titel. */
  describe: (row: Record<string, unknown>) => string;
  /** Bezeichnung im Satz, z. B. „den Countdown“. */
  noun: string;
}

const META_COLUMNS = ['created_at', 'created_by', 'updated_at', 'updated_by'];

function stripMeta(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !META_COLUMNS.includes(k)));
}

/** Legt POST/PATCH/DELETE-Routen an, die immer Autor + Protokoll schreiben. */
export function registerCrud(app: FastifyInstance, ctx: ModuleContext, opts: CrudOptions): void {
  const { db, audit } = ctx;
  const find = (id: number) =>
    db.prepare(`SELECT * FROM ${opts.table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;

  app.post(`/api/${opts.module}`, async (req, reply) => {
    const actor = requireUser(req);
    const values = opts.validate((req.body ?? {}) as Record<string, unknown>, null);
    const at = ctx.now().toISOString();
    const row = { ...values, created_at: at, created_by: actor.id, updated_at: at, updated_by: actor.id };
    const keys = Object.keys(row);
    const created = transaction(db, () => {
      const result = db
        .prepare(`INSERT INTO ${opts.table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
        .run(...keys.map((k) => row[k as keyof typeof row] as SqlValue));
      const saved = find(Number(result.lastInsertRowid))!;
      audit.record({
        actor,
        module: opts.module,
        action: 'create',
        entityId: Number(saved.id),
        summary: `${actor.name} hat ${opts.noun} „${opts.describe(saved)}“ angelegt`,
        after: stripMeta(saved),
      });
      return saved;
    });
    await ctx.refresh();
    return reply.code(201).send({ id: created.id });
  });

  app.patch(`/api/${opts.module}/:id`, async (req) => {
    const actor = requireUser(req);
    const id = parseId((req.params as { id: string }).id);
    const existing = find(id);
    if (!existing) throw notFound();
    const values = opts.validate((req.body ?? {}) as Record<string, unknown>, existing);
    const row: Record<string, SqlValue> = { ...values, updated_at: ctx.now().toISOString(), updated_by: actor.id };
    const keys = Object.keys(row);
    transaction(db, () => {
      db.prepare(`UPDATE ${opts.table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
        ...keys.map((k) => row[k]),
        id,
      );
      const saved = find(id)!;
      audit.record({
        actor,
        module: opts.module,
        action: 'update',
        entityId: id,
        summary: `${actor.name} hat ${opts.noun} „${opts.describe(saved)}“ geändert`,
        before: stripMeta(existing),
        after: stripMeta(saved),
      });
    });
    await ctx.refresh();
    return { id };
  });

  app.delete(`/api/${opts.module}/:id`, async (req, reply) => {
    const actor = requireUser(req);
    const id = parseId((req.params as { id: string }).id);
    const existing = find(id);
    if (!existing) throw notFound();
    transaction(db, () => {
      db.prepare(`DELETE FROM ${opts.table} WHERE id = ?`).run(id);
      audit.record({
        actor,
        module: opts.module,
        action: 'delete',
        entityId: id,
        summary: `${actor.name} hat ${opts.noun} „${opts.describe(existing)}“ gelöscht`,
        before: stripMeta(existing),
      });
    });
    await ctx.refresh();
    return noContent(reply);
  });
}

/** Eingabe-Helfer für validate(). */
export function textField(value: unknown, label: string, { max = 100, required = true } = {}): string | null {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (required) throw new ValidationError(`${label} fehlt.`);
    return null;
  }
  if (typeof value !== 'string') throw new ValidationError(`${label} ist ungültig.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ValidationError(`${label} ist zu lang (max. ${max} Zeichen).`);
  return trimmed;
}

export class ValidationError extends Error {
  statusCode = 400;
}
