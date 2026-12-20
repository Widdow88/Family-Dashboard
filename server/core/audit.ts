import type { Db } from '../db/database.ts';

export type AuditAction = 'create' | 'update' | 'delete' | 'login' | 'logout';

export interface Actor {
  id: number;
  name: string;
}

export interface AuditEntry {
  id: number;
  at: string;
  userId: number | null;
  userName: string | null;
  module: string;
  action: AuditAction;
  entityId: number | null;
  summary: string;
  before: unknown;
  after: unknown;
}

/** Felder, die nie im Protokoll landen dürfen. */
const SECRET_FIELDS = new Set(['pin', 'pin_hash', 'pinHash', 'password', 'token', 'token_hash']);

function scrub(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(scrub);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !SECRET_FIELDS.has(key))
      .map(([key, v]) => [key, scrub(v)]),
  );
}

export class AuditLog {
  private db: Db;
  private now: () => Date;

  constructor(db: Db, now: () => Date) {
    this.db = db;
    this.now = now;
  }

  record(entry: {
    actor: Actor | null;
    module: string;
    action: AuditAction;
    entityId?: number | null;
    summary: string;
    before?: unknown;
    after?: unknown;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_log (at, user_id, user_name, module, action, entity_id, summary, before_json, after_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.now().toISOString(),
        entry.actor?.id ?? null,
        entry.actor?.name ?? null,
        entry.module,
        entry.action,
        entry.entityId ?? null,
        entry.summary,
        entry.before === undefined ? null : JSON.stringify(scrub(entry.before)),
        entry.after === undefined ? null : JSON.stringify(scrub(entry.after)),
      );
  }

  list(options: { limit?: number; before?: number; module?: string } = {}): AuditEntry[] {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.before) {
      where.push('id < ?');
      params.push(options.before);
    }
    if (options.module) {
      where.push('module = ?');
      params.push(options.module);
    }
    const sql = `SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...params, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as number,
      at: r.at as string,
      userId: (r.user_id as number | null) ?? null,
      userName: (r.user_name as string | null) ?? null,
      module: r.module as string,
      action: r.action as AuditAction,
      entityId: (r.entity_id as number | null) ?? null,
      summary: r.summary as string,
      before: r.before_json ? JSON.parse(r.before_json as string) : null,
      after: r.after_json ? JSON.parse(r.after_json as string) : null,
    }));
  }
}
