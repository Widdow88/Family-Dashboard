import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/database.ts';
import type { AuditLog } from '../core/audit.ts';
import type { EventHub } from '../core/events.ts';
import { HttpError, badRequest, isHttps, isRemoteRequest, notFound, parseId, readCookie, requireAdmin, requireUser, setCookie, noContent } from '../core/http.ts';
import { registerRemote } from './remote.ts';
import { PIN_PATTERN, hashPin, hashToken, newSessionToken, verifyPin } from './pin.ts';

export type Role = 'admin' | 'member';

export interface SessionUser {
  id: number;
  name: string;
  color: string;
  avatar: string | null;
  role: Role;
  /** Darf die Seite „Zuhause“ sehen und bedienen (Eltern immer) */
  home: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
    /** Anfrage kommt von unterwegs (über den Reverse-Proxy) */
    remote: boolean;
  }
}

export const SESSION_COOKIE = 'fd_session';
const MAX_ATTEMPTS = 5;
const BASE_LOCK_MS = 5 * 60_000;
const MAX_LOCK_MS = 60 * 60_000;

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
// iOS-Systemfarben
export const DEFAULT_COLORS = ['#007aff', '#ff9500', '#34c759', '#af52de', '#ff2d55', '#5ac8fa', '#ffcc00', '#a2845e'];

interface UserRow {
  id: number;
  name: string;
  color: string;
  avatar: string | null;
  role: Role;
  pin_hash: string;
  failed_attempts: number;
  locked_until: string | null;
  layout: string | null;
  home_access: number;
}

/** Eigene Ansicht: Reihenfolge der Kacheln und ausgeblendete Kacheln (Modul-IDs). */
export interface Layout {
  order: string[];
  hidden: string[];
  /** Eigene Ansicht der Seite „Zuhause“ (Karten: device:<id>, area:<Name>, appliances) */
  home?: { order: string[]; hidden: string[] } | null;
}

const MODULE_ID = /^[a-z0-9-]{1,40}$/;

function parseLayout(raw: string | null): Layout | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Layout;
    return Array.isArray(v.order) && Array.isArray(v.hidden) ? v : null;
  } catch {
    return null;
  }
}

function validLayout(body: unknown): Layout {
  const b = (body ?? {}) as Record<string, unknown>;
  const list = (v: unknown) => {
    if (!Array.isArray(v) || v.length > 50 || !v.every((x) => typeof x === 'string' && MODULE_ID.test(x))) {
      throw badRequest('Ungültige Ansicht.');
    }
    return [...new Set(v as string[])];
  };
  const order = list(b.order);
  const hidden = list(b.hidden);
  if (b.home === undefined || b.home === null) return { order, hidden };
  const h = b.home as Record<string, unknown>;
  const cards = (v: unknown) => {
    if (!Array.isArray(v) || v.length > 200 || !v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 80)) {
      throw badRequest('Ungültige Ansicht.');
    }
    return [...new Set(v as string[])];
  };
  return { order, hidden, home: { order: cards(h.order), hidden: cards(h.hidden) } };
}

function toPublic(row: UserRow): SessionUser {
  return { id: row.id, name: row.name, color: row.color, avatar: row.avatar ?? null, role: row.role, home: row.role === 'admin' || row.home_access === 1 };
}

export interface AuthOptions {
  db: Db;
  audit: AuditLog;
  events: EventHub;
  sessionDays: number;
  now: () => Date;
  /** Öffentliche Adresse für unterwegs (leer = keine) */
  publicUrl: string;
}

/** Ohne freigeschaltetes Gerät von unterwegs erreichbar (alles andere unter /api/ nicht) */
const REMOTE_OPEN = new Set(['GET /api/health', 'GET /api/auth/state', 'POST /api/remote/redeem']);
const NOT_PAIRED = 'Dieses Gerät ist für unterwegs nicht freigeschaltet.';

/** Sitzungen werden bei Nutzung verlängert, höchstens einmal pro Tag. */
const RENEW_AFTER_MS = 86_400_000;

/** Pfad ohne Prozent-Kodierung, klein geschrieben („/%61pi/x“ → „/api/x“) */
function decodedPath(url: string): string {
  const path = url.split('?')[0];
  try {
    return decodeURIComponent(path).toLowerCase();
  } catch {
    return '/api'; // kaputt kodiert: wie API behandeln (gesperrt)
  }
}

export function registerAuth(app: FastifyInstance, opts: AuthOptions): void {
  const { db, audit, events, now } = opts;
  const sessionMs = opts.sessionDays * 86_400_000;

  const userById = (id: number) => db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  const listUsers = () => (db.prepare('SELECT * FROM users ORDER BY name').all() as unknown as UserRow[]).map(toPublic);
  const userCount = () => (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  const adminCount = () => (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number }).n;

  const publicHost = opts.publicUrl ? new URL(opts.publicUrl).hostname.toLowerCase() : null;

  // Von unterwegs? (vor allem anderen, auch vor dem Lesen der Sitzung)
  app.decorateRequest('remote', false);
  app.addHook('onRequest', async (req) => {
    req.remote = isRemoteRequest(req, publicHost);
  });

  // Sitzung aus dem Cookie lesen.
  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) return;
    const row = db
      .prepare(
        `SELECT u.*, s.expires_at AS session_expires FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(hashToken(token)) as (UserRow & { session_expires: string }) | undefined;
    if (!row) return;
    if (Date.parse(row.session_expires) <= now().getTime()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      return;
    }
    req.user = toPublic(row);
    // Gleitende Sitzung: Wer das Dashboard nutzt, bleibt angemeldet. Höchstens einmal am Tag
    // verlängern, damit nicht jede Anfrage in die Datenbank schreibt.
    const t = now().getTime();
    if (Date.parse(row.session_expires) - t < sessionMs - RENEW_AFTER_MS) {
      db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(new Date(t + sessionMs).toISOString(), hashToken(token));
      setCookie(reply, SESSION_COOKIE, token, Math.floor(sessionMs / 1000), isHttps(req));
    }
  });

  // Von unterwegs ohne freigeschaltetes Gerät: keine Daten, nur Anmeldeseite und Einlösen eines Codes.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.remote || req.user) return;
    // Nach der gefundenen Route entscheiden, nicht nach der rohen Adresse: „/%61pi/users“ landet
    // im Router ebenfalls bei „/api/users“ und darf nicht an der Sperre vorbeikommen.
    const route = req.routeOptions.url ?? '';
    if (REMOTE_OPEN.has(`${req.method} ${route}`)) return;
    // Oberfläche (statische Dateien), aber nichts, was nach /api/ aussieht
    if ((route === '/*' || route === '/' || route === '') && !decodedPath(req.url).startsWith('/api')) return;
    return reply.code(401).send({ error: NOT_PAIRED });
  });

  function startSession(reply: FastifyReply, req: FastifyRequest, userId: number, remote = false) {
    const userAgent = req.headers['user-agent'];
    const token = newSessionToken();
    const created = now();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(created.toISOString());
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent, remote) VALUES (?, ?, ?, ?, ?, ?)').run(
      hashToken(token),
      userId,
      created.toISOString(),
      new Date(created.getTime() + sessionMs).toISOString(),
      userAgent?.slice(0, 200) ?? null,
      remote ? 1 : 0,
    );
    setCookie(reply, SESSION_COOKIE, token, Math.floor(sessionMs / 1000), isHttps(req));
  }

  function validateName(name: unknown): string {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed.length < 1 || trimmed.length > 40) throw badRequest('Bitte einen Namen (1–40 Zeichen) angeben.');
    if (db.prepare('SELECT id FROM users WHERE name = ?').get(trimmed)) throw badRequest('Diesen Namen gibt es schon.');
    return trimmed;
  }

  function validatePin(pin: unknown): string {
    if (typeof pin !== 'string' || !PIN_PATTERN.test(pin)) throw badRequest('Die PIN muss aus 4 bis 6 Ziffern bestehen.');
    return pin;
  }

  function validateColor(color: unknown, fallbackIndex: number): string {
    if (color === undefined || color === null || color === '') return DEFAULT_COLORS[fallbackIndex % DEFAULT_COLORS.length];
    if (typeof color !== 'string' || !COLOR_PATTERN.test(color)) throw badRequest('Ungültige Farbe.');
    return color;
  }

  async function createUser(input: { name: unknown; pin: unknown; color?: unknown; role: Role }, actorId: number | null) {
    const name = validateName(input.name);
    const pin = validatePin(input.pin);
    const color = validateColor(input.color, userCount());
    const pinHash = await hashPin(pin);
    const at = now().toISOString();
    const result = db
      .prepare(
        `INSERT INTO users (name, color, role, pin_hash, created_at, created_by, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(name, color, input.role, pinHash, at, actorId, at, actorId);
    return toPublic(userById(Number(result.lastInsertRowid))!);
  }

  // Öffentlich: wer ist angemeldet, wer kann sich anmelden?
  app.get('/api/auth/state', async (req) => ({
    // Von unterwegs ohne freigeschaltetes Gerät nichts verraten (auch nicht, wer zur Familie gehört)
    needsSetup: req.remote && !req.user ? false : userCount() === 0,
    user: req.user,
    users: req.remote && !req.user ? [] : listUsers(),
    remote: req.remote,
    /** Adresse für unterwegs, damit die Oberfläche Geräte freischalten kann */
    publicUrl: opts.publicUrl || null,
    // Eigene Ansicht des angemeldeten Benutzers (null = Standard)
    layout: req.user ? parseLayout(userById(req.user.id)?.layout ?? null) : null,
  }));

  // Eigene Ansicht speichern (null/leer = zurück zum Standard). Folgt dem Benutzer auf jedes Gerät.
  app.put('/api/me/layout', async (req) => {
    const user = requireUser(req);
    const body = req.body as Record<string, unknown> | null;
    const layout = body && body.reset === true ? null : validLayout(body);
    db.prepare('UPDATE users SET layout = ? WHERE id = ?').run(layout ? JSON.stringify(layout) : null, user.id);
    return { layout };
  });

  // Ersteinrichtung: legt den ersten Admin an (nur, solange es noch niemanden gibt).
  app.post('/api/auth/setup', async (req, reply) => {
    if (req.remote) throw new HttpError(403, 'Die Einrichtung geht nur im Heimnetz.');
    if (userCount() > 0) throw new HttpError(409, 'Die Einrichtung ist schon abgeschlossen.');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const user = await createUser({ name: body.name, pin: body.pin, color: body.color, role: 'admin' }, null);
    audit.record({ actor: user, module: 'users', action: 'create', entityId: user.id, summary: `${user.name} als erster Admin angelegt`, after: user });
    startSession(reply, req, user.id);
    events.publish({ type: 'users' });
    return reply.code(201).send({ user });
  });

  app.post('/api/auth/login', async (req, reply) => {
    // Von außen kein Raten von PINs: Geräte werden zuhause freigeschaltet
    if (req.remote) throw new HttpError(403, 'Von unterwegs geht keine Anmeldung mit PIN. Das Gerät zuhause unter „Unterwegs-Zugang“ freischalten.');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const userId = Number(body.userId);
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const row = Number.isInteger(userId) ? userById(userId) : undefined;
    if (!row) throw new HttpError(401, 'PIN falsch.');

    const current = now();
    if (row.locked_until && Date.parse(row.locked_until) > current.getTime()) {
      const minutes = Math.ceil((Date.parse(row.locked_until) - current.getTime()) / 60_000);
      throw new HttpError(429, `Zu viele Fehlversuche. Bitte in ${minutes} Min. erneut versuchen.`);
    }

    if (!(await verifyPin(pin, row.pin_hash))) {
      const attempts = row.failed_attempts + 1;
      let lockedUntil: string | null = null;
      if (attempts >= MAX_ATTEMPTS) {
        const lockMs = Math.min(BASE_LOCK_MS * 2 ** (attempts - MAX_ATTEMPTS), MAX_LOCK_MS);
        lockedUntil = new Date(current.getTime() + lockMs).toISOString();
      }
      db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run(attempts, lockedUntil, row.id);
      if (lockedUntil) throw new HttpError(429, 'Zu viele Fehlversuche. Die Anmeldung ist kurz gesperrt.');
      throw new HttpError(401, 'PIN falsch.');
    }

    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(row.id);
    startSession(reply, req, row.id);
    const user = toPublic(row);
    audit.record({ actor: user, module: 'users', action: 'login', entityId: user.id, summary: `${user.name} hat sich angemeldet` });
    return { user };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) {
      db.prepare('DELETE FROM push_subscriptions WHERE session_hash = ?').run(hashToken(token));
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    }
    if (req.user) {
      audit.record({ actor: req.user, module: 'users', action: 'logout', entityId: req.user.id, summary: `${req.user.name} hat sich abgemeldet` });
    }
    setCookie(reply, SESSION_COOKIE, '', 0, isHttps(req));
    return noContent(reply);
  });

  app.get('/api/users', async () => listUsers());

  app.post('/api/users', async (req, reply) => {
    const actor = requireAdmin(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const role: Role = body.role === 'admin' ? 'admin' : 'member';
    const user = await createUser({ name: body.name, pin: body.pin, color: body.color, role }, actor.id);
    audit.record({ actor, module: 'users', action: 'create', entityId: user.id, summary: `${actor.name} hat ${user.name} angelegt`, after: user });
    events.publish({ type: 'users' });
    return reply.code(201).send(user);
  });

  // Admins dürfen alles ändern; jeder darf die eigene Farbe und PIN ändern.
  app.patch('/api/users/:id', async (req) => {
    const actor = requireUser(req);
    const id = parseId((req.params as { id: string }).id);
    const row = userById(id);
    if (!row) throw notFound('Benutzer');
    const isSelf = actor.id === id;
    if (!isSelf && actor.role !== 'admin') throw new HttpError(403, 'Nur Eltern (Admins) dürfen andere Benutzer ändern.');

    const body = (req.body ?? {}) as Record<string, unknown>;
    const before = toPublic(row);
    const updates: Record<string, string | number | null> = {};
    const changes: string[] = [];

    if (body.name !== undefined && body.name !== row.name) {
      if (actor.role !== 'admin') throw new HttpError(403, 'Nur Eltern (Admins) dürfen Namen ändern.');
      updates.name = validateName(body.name);
      changes.push('Name');
    }
    if (body.color !== undefined && body.color !== row.color) {
      updates.color = validateColor(body.color, 0);
      changes.push('Farbe');
    }
    if (body.role !== undefined && body.role !== row.role) {
      if (actor.role !== 'admin') throw new HttpError(403, 'Nur Eltern (Admins) dürfen Rollen ändern.');
      if (body.role !== 'admin' && body.role !== 'member') throw badRequest('Ungültige Rolle.');
      if (row.role === 'admin' && adminCount() <= 1) throw badRequest('Es muss mindestens einen Admin geben.');
      updates.role = body.role;
      changes.push('Rolle');
    }
    if (body.home !== undefined && (body.home === true) !== (row.home_access === 1)) {
      if (actor.role !== 'admin') throw new HttpError(403, 'Nur Eltern (Admins) dürfen „Zuhause“ freigeben.');
      updates.home_access = body.home === true ? 1 : 0;
      changes.push('Zugriff auf Zuhause');
    }
    if (body.pin !== undefined) {
      updates.pin_hash = await hashPin(validatePin(body.pin));
      updates.failed_attempts = 0;
      updates.locked_until = null;
      changes.push('PIN');
    }
    if (changes.length === 0) return before;

    updates.updated_at = now().toISOString();
    updates.updated_by = actor.id;
    const keys = Object.keys(updates);
    db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => updates[k]), id);
    if (updates.pin_hash && !isSelf) {
      // PIN von einem Admin zurückgesetzt: alle Sitzungen dieses Benutzers beenden.
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    const after = toPublic(userById(id)!);
    audit.record({
      actor,
      module: 'users',
      action: 'update',
      entityId: id,
      summary: `${actor.name} hat bei ${after.name} geändert: ${changes.join(', ')}`,
      before,
      after,
    });
    events.publish({ type: 'users' });
    return after;
  });

  app.delete('/api/users/:id', async (req, reply) => {
    const actor = requireAdmin(req);
    const id = parseId((req.params as { id: string }).id);
    const row = userById(id);
    if (!row) throw notFound('Benutzer');
    if (id === actor.id) throw badRequest('Du kannst dich nicht selbst löschen.');
    if (row.role === 'admin' && adminCount() <= 1) throw badRequest('Es muss mindestens einen Admin geben.');
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    audit.record({ actor, module: 'users', action: 'delete', entityId: id, summary: `${actor.name} hat ${row.name} gelöscht`, before: toPublic(row) });
    events.publish({ type: 'users' });
    return noContent(reply);
  });

  registerRemote(app, { db, audit, now, publicUrl: opts.publicUrl, startSession });

  // Verlauf: nur für angemeldete Familienmitglieder.
  app.get('/api/audit', async (req) => {
    requireUser(req);
    const q = req.query as Record<string, string | undefined>;
    return audit.list({
      limit: q.limit ? Number(q.limit) : undefined,
      before: q.before ? Number(q.before) : undefined,
      module: q.module || undefined,
    });
  });
}
