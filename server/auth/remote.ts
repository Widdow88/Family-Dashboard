import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/database.ts';
import type { AuditLog } from '../core/audit.ts';
import { HttpError, clientIp, noContent, notFound, parseId, requireUser } from '../core/http.ts';
import { hashToken } from './pin.ts';

/**
 * Unterwegs-Zugang: Von außen gibt es keine PIN-Anmeldung. Stattdessen erzeugt ein angemeldetes
 * Familienmitglied einen Einmal-Code (10 Minuten gültig), mit dem ein Gerät eine Sitzung bekommt.
 * Das Gerät bleibt danach angemeldet wie zuhause auch (gleitende Sitzung) und kann wieder gesperrt werden.
 */

/** Ohne leicht verwechselbare Zeichen (0/O, 1/I/L) */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
export const CODE_MINUTES = 10;

/** Fehlversuche beim Einlösen: pro Absender und insgesamt (gegen verteiltes Raten) */
const PER_IP_LIMIT = 10;
const GLOBAL_LIMIT = 50;
const WINDOW_MS = 60 * 60_000;

export function newCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

/** „abcd-efgh“, „ABCD EFGH“ → „ABCDEFGH“ */
export function normalizeCode(input: unknown): string {
  return typeof input === 'string' ? input.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

/** Kurzer Gerätename aus dem User-Agent für die Liste („iPhone · Safari“) */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? '';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Gerät';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${os} · ${browser}` : os;
}

export interface RemoteOptions {
  db: Db;
  audit: AuditLog;
  now: () => Date;
  publicUrl: string;
  startSession: (reply: FastifyReply, req: FastifyRequest, userId: number, remote?: boolean) => void;
}

export function registerRemote(app: FastifyInstance, opts: RemoteOptions): void {
  const { db, audit, now } = opts;
  const failures: { ip: string; at: number }[] = [];

  const recentFailures = (t: number) => {
    while (failures.length && failures[0].at < t - WINDOW_MS) failures.shift();
    return failures;
  };

  // Code für ein weiteres Gerät erzeugen (angemeldet; zuhause oder von einem schon freigeschalteten Gerät)
  app.post('/api/remote/codes', async (req) => {
    const user = requireUser(req);
    const t = now();
    const code = newCode();
    db.prepare('DELETE FROM remote_codes WHERE expires_at <= ? OR user_id = ?').run(t.toISOString(), user.id);
    const expiresAt = new Date(t.getTime() + CODE_MINUTES * 60_000).toISOString();
    db.prepare('INSERT INTO remote_codes (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(hashToken(code), user.id, t.toISOString(), expiresAt);
    return {
      code: `${code.slice(0, 4)}-${code.slice(4)}`,
      expiresAt,
      // Code steht hinter „#“: geht nicht an den Server und taucht nicht in Proxy-Logs auf
      url: opts.publicUrl ? `${opts.publicUrl}/#/unterwegs?code=${code}` : null,
    };
  });

  app.post('/api/remote/redeem', async (req, reply) => {
    const t = now().getTime();
    const ip = clientIp(req);
    const recent = recentFailures(t);
    if (recent.length >= GLOBAL_LIMIT || recent.filter((f) => f.ip === ip).length >= PER_IP_LIMIT) {
      throw new HttpError(429, 'Zu viele falsche Codes. Bitte später erneut versuchen.');
    }
    const code = normalizeCode((req.body as Record<string, unknown> | null)?.code);
    const row =
      code.length === CODE_LENGTH
        ? (db.prepare('SELECT user_id, expires_at FROM remote_codes WHERE code_hash = ?').get(hashToken(code)) as { user_id: number; expires_at: string } | undefined)
        : undefined;
    if (!row || Date.parse(row.expires_at) <= t) {
      failures.push({ ip, at: t });
      throw new HttpError(401, 'Der Code stimmt nicht oder ist abgelaufen. Bitte zuhause einen neuen erzeugen.');
    }
    // Nur einmal nutzbar
    db.prepare('DELETE FROM remote_codes WHERE code_hash = ?').run(hashToken(code));
    opts.startSession(reply, req, row.user_id, true);
    const user = db.prepare('SELECT id, name FROM users WHERE id = ?').get(row.user_id) as { id: number; name: string };
    audit.record({
      actor: user,
      module: 'users',
      action: 'login',
      entityId: user.id,
      summary: `${user.name} hat ein Gerät für unterwegs freigeschaltet (${deviceLabel(req.headers['user-agent'] ?? null)})`,
    });
    return { ok: true };
  });

  // Freigeschaltete Geräte: die eigenen, Eltern sehen alle
  app.get('/api/remote/devices', async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare(
        `SELECT s.rowid AS id, s.user_id, u.name, s.created_at, s.expires_at, s.user_agent FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.remote = 1 AND s.expires_at > ? ${user.role === 'admin' ? '' : 'AND s.user_id = ?'} ORDER BY s.created_at DESC`,
      )
      .all(...(user.role === 'admin' ? [now().toISOString()] : [now().toISOString(), user.id])) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      userName: String(r.name),
      device: deviceLabel((r.user_agent as string | null) ?? null),
      createdAt: String(r.created_at),
    }));
  });

  app.delete('/api/remote/devices/:id', async (req, reply) => {
    const user = requireUser(req);
    const id = parseId((req.params as { id: string }).id);
    const row = db.prepare('SELECT s.user_id, s.user_agent, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.rowid = ? AND s.remote = 1').get(id) as
      | { user_id: number; user_agent: string | null; name: string }
      | undefined;
    if (!row || (row.user_id !== user.id && user.role !== 'admin')) throw notFound('Gerät');
    // Mit der Sitzung enden auch die Mitteilungen an dieses Gerät (Abos hängen an der Sitzung)
    db.prepare('DELETE FROM push_subscriptions WHERE session_hash = (SELECT token_hash FROM sessions WHERE rowid = ?)').run(id);
    db.prepare('DELETE FROM sessions WHERE rowid = ?').run(id);
    audit.record({
      actor: user,
      module: 'users',
      action: 'logout',
      entityId: row.user_id,
      summary: `${user.name} hat ein Gerät von ${row.name} für unterwegs gesperrt (${deviceLabel(row.user_agent)})`,
    });
    return noContent(reply);
  });
}
