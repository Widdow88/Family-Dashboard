import { randomBytes } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.ts';
import type { Db } from '../db/database.ts';
import type { ModuleRegistry } from '../core/module.ts';
import { HttpError, badRequest, readCookie, requireUser } from '../core/http.ts';
import { SESSION_COOKIE } from '../auth/auth.ts';
import { hashToken } from '../auth/pin.ts';
import { generateVapidKeys, sendPush, validSubscription, type PushContent, type PushFetch, type VapidKeys } from './webpush.ts';
import { todayIn } from '../core/dates.ts';
import { addDaysIso, fromLocal, toLocal } from '../core/recurrence.ts';
import type { WasteData } from '../modules/waste/index.ts';
import type { BirthdaysData } from '../modules/birthdays/index.ts';
import type { CalendarData } from '../modules/calendar/index.ts';
import { ALL_DAY_TIME, parseReminders, type TodosData } from '../modules/todos/index.ts';
import type { RingEvent } from '../modules/doorbell/index.ts';
import type { GarageEvent } from '../modules/home/index.ts';
import type { ApplianceEvent, AppliancesData } from '../modules/appliances/index.ts';

/**
 * Erinnerungen aufs Handy über ntfy (App für iPhone/Android, kein Konto nötig).
 * Jede Person hat einen eigenen, geheimen Kanal („Thema“) und stellt selbst ein, woran sie erinnert wird.
 */

export type ReminderKind = 'waste' | 'birthdays' | 'calendar' | 'todos';
export const KINDS: ReminderKind[] = ['waste', 'birthdays', 'calendar', 'todos'];

export interface Rule {
  enabled: boolean;
  /** Uhrzeit „HH:MM“ in der Familien-Zeitzone */
  time: string;
}

export type Rules = Record<ReminderKind, Rule> & {
  /** Türklingel: sofort beim Klingeln, mit Bild (keine Uhrzeit) */
  doorbell: { enabled: boolean };
  /** Garagentor: Meldung, wenn es abends automatisch geschlossen wurde (oder nicht ging) */
  garage: { enabled: boolean };
  /** Hausgeräte (Home Connect): Wäsche/Geschirr fertig, Wäsche liegt noch drin */
  laundry: { enabled: boolean };
  /** Backofen: vorgeheizt, Zeit abgelaufen */
  oven: { enabled: boolean };
  /** Auch an die ntfy-App schicken (zusätzlich zu Mitteilungen in der Dashboard-App) */
  ntfy: { enabled: boolean };
};

export const DEFAULT_RULES: Rules = {
  waste: { enabled: false, time: '18:00' },
  birthdays: { enabled: false, time: '07:00' },
  calendar: { enabled: false, time: '07:00' },
  todos: { enabled: false, time: '07:00' },
  doorbell: { enabled: false },
  garage: { enabled: false },
  laundry: { enabled: false },
  oven: { enabled: false },
  ntfy: { enabled: true },
};

/** Verpasste Erinnerungen (z. B. Container-Neustart) werden bis zu so lange danach noch verschickt. */
const CATCH_UP_MINUTES = 180;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface Message {
  title: string;
  message: string;
  tags: string[];
  /** ntfy-Priorität 1–5 (Standard 3); 4 = „hoch“, klingelt auch bei Fokus-Einstellungen eher durch */
  priority?: number;
}

interface Sources {
  waste?: WasteData | null;
  birthdays?: BirthdaysData | null;
  calendar?: CalendarData | null;
  todos?: TodosData | null;
}

const joinNames = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} und ${names[names.length - 1]}` : (names[0] ?? '');

/** Text der Erinnerung – oder null, wenn es heute nichts zu erinnern gibt. */
export function compose(kind: ReminderKind, src: Sources, today: string, userId: number): Message | null {
  switch (kind) {
    case 'waste': {
      const tomorrow = addDaysIso(today, 1);
      const bins = (src.waste?.next ?? []).filter((p) => p.date === tomorrow);
      if (!bins.length) return null;
      return {
        title: 'Heute Abend rausstellen',
        message: `${joinNames(bins.map((p) => p.label))} wird morgen abgeholt.`,
        tags: ['wastebasket'],
      };
    }
    case 'birthdays': {
      const todays = (src.birthdays?.birthdays ?? []).filter((b) => b.nextDate === today);
      if (!todays.length) return null;
      const lines = todays.map((b) => (b.turns ? `${b.name} wird heute ${b.turns}` : `${b.name} hat heute Geburtstag`));
      return { title: todays.length > 1 ? 'Geburtstage heute' : 'Geburtstag heute', message: lines.join('\n'), tags: ['birthday'] };
    }
    case 'calendar': {
      const day = (src.calendar?.days ?? []).find((d) => d.date === today);
      if (!day?.events.length) return null;
      const lines = day.events.map((e) => {
        const when = e.allDay || !e.start ? 'ganztägig' : e.end ? `${e.start}–${e.end}` : e.start;
        return `${when} · ${e.title}`;
      });
      return { title: day.events.length > 1 ? `Heute ${day.events.length} Termine` : 'Heute 1 Termin', message: lines.join('\n'), tags: ['calendar'] };
    }
    case 'todos': {
      const mine = (src.todos?.open ?? []).filter((t) => t.assignee?.id === userId && t.dueDate !== null && t.dueDate <= today);
      if (!mine.length) return null;
      const lines = mine.map((t) => (t.dueDate! < today ? `${t.title} (überfällig)` : t.title));
      return { title: mine.length > 1 ? `${mine.length} To-Dos für heute` : 'To-Do für heute', message: lines.join('\n'), tags: ['white_check_mark'] };
    }
  }
}

/** Welche Erinnerungen sind jetzt fällig? (Uhrzeit erreicht, höchstens 3 Stunden her) */
export function dueKinds(rules: Rules, minutesNow: number): ReminderKind[] {
  return KINDS.filter((kind) => {
    const rule = rules[kind];
    if (!rule?.enabled || !TIME.test(rule.time)) return false;
    const [h, m] = rule.time.split(':').map(Number);
    const diff = minutesNow - (h * 60 + m);
    return diff >= 0 && diff <= CATCH_UP_MINUTES;
  });
}

export function parseRules(raw: string | null): Rules {
  let stored: Partial<Rules> = {};
  try {
    stored = raw ? (JSON.parse(raw) as Partial<Rules>) : {};
  } catch {
    stored = {};
  }
  return {
    ...Object.fromEntries(KINDS.map((k) => [k, { ...DEFAULT_RULES[k], ...(stored[k] ?? {}) }])),
    doorbell: { enabled: stored.doorbell?.enabled === true },
    garage: { enabled: stored.garage?.enabled === true },
    laundry: { enabled: stored.laundry?.enabled === true },
    oven: { enabled: stored.oven?.enabled === true },
    // Wer ntfy schon nutzt, behält es; abschalten nur ausdrücklich
    ntfy: { enabled: stored.ntfy?.enabled !== false },
  } as Rules;
}

function validRules(body: unknown): Rules {
  const b = (body ?? {}) as Record<string, unknown>;
  const rules = {} as Rules;
  for (const kind of KINDS) {
    const r = (b[kind] ?? {}) as Record<string, unknown>;
    if (typeof r.enabled !== 'boolean' || typeof r.time !== 'string' || !TIME.test(r.time)) {
      throw badRequest('Bitte für jede Erinnerung eine gültige Uhrzeit angeben.');
    }
    rules[kind] = { enabled: r.enabled, time: r.time };
  }
  const door = (b.doorbell ?? {}) as Record<string, unknown>;
  rules.doorbell = { enabled: door.enabled === true };
  rules.garage = { enabled: ((b.garage ?? {}) as Record<string, unknown>).enabled === true };
  rules.laundry = { enabled: ((b.laundry ?? {}) as Record<string, unknown>).enabled === true };
  rules.oven = { enabled: ((b.oven ?? {}) as Record<string, unknown>).enabled === true };
  rules.ntfy = { enabled: ((b.ntfy ?? {}) as Record<string, unknown>).enabled !== false };
  return rules;
}

/** Geheimer Kanalname: nicht zu erraten, nur Zeichen, die ntfy erlaubt. */
export function newTopic(): string {
  return `familie-${randomBytes(15).toString('base64url')}`;
}

/**
 * To-Do-Erinnerungen („1 Stunde vorher“ …): welche jetzt fällig sind. Sind mehrere auf einmal fällig
 * (z. B. nach einem Neustart oder bei einem kurzfristig angelegten To-Do), kommt nur eine Nachricht.
 */
export function dueTodoReminders(offsets: number[], dueAtMs: number, nowMs: number, sent: Set<number>): { send: number | null; mark: number[] } {
  const due = offsets
    .filter((o) => {
      if (sent.has(o)) return false;
      const fireAt = dueAtMs - o * 60_000;
      // „vorher“-Erinnerungen nur bis zur Fälligkeit; „am Tag“ (0) bis zu 3 Stunden danach nachholen
      const until = o === 0 ? fireAt + CATCH_UP_MINUTES * 60_000 : dueAtMs;
      return nowMs >= fireAt && nowMs < until;
    })
    .sort((a, b) => a - b);
  return { send: due.length ? due[0] : null, mark: due };
}

/** Text einer To-Do-Erinnerung, z. B. „Fällig in 10 Minuten (14:00)“ oder „Fällig morgen um 14:00“. */
export function todoReminderMessage(
  todo: { title: string; note: string | null; dueDate: string; dueTime: string | null },
  dueAtMs: number,
  nowMs: number,
  timeZone: string,
): Message {
  const minutes = Math.max(1, Math.round((dueAtMs - nowMs) / 60_000));
  const today = todayIn(timeZone, new Date(nowMs));
  const note = todo.note ? `\n${todo.note}` : '';
  if (!todo.dueTime) {
    const day = todo.dueDate === today ? 'heute' : todo.dueDate === addDaysIso(today, 1) ? 'morgen' : `am ${todo.dueDate.slice(8, 10)}.${todo.dueDate.slice(5, 7)}.`;
    return { title: todo.title, message: `Fällig ${day}${note}`, tags: ['alarm_clock'] };
  }
  let when: string;
  if (minutes < 60) when = `in ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'} (${todo.dueTime})`;
  else if (todo.dueDate === today) when = `heute um ${todo.dueTime}`;
  else if (todo.dueDate === addDaysIso(today, 1)) when = `morgen um ${todo.dueTime}`;
  else when = `am ${todo.dueDate.slice(8, 10)}.${todo.dueDate.slice(5, 7)}. um ${todo.dueTime}`;
  return { title: todo.title, message: `Fällig ${when}${note}`, tags: ['alarm_clock'] };
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function sendNtfy(fetchFn: Fetch, baseUrl: string, topic: string, msg: Message): Promise<void> {
  const res = await fetchFn(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title: msg.title, message: msg.message, tags: msg.tags, ...(msg.priority ? { priority: msg.priority } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`ntfy antwortet mit HTTP ${res.status}`);
}

/** Nachricht mit Bild als Anhang (ntfy zeigt es direkt in der Mitteilung). */
export async function sendNtfyPhoto(fetchFn: Fetch, baseUrl: string, topic: string, msg: Message, jpeg: Buffer, filename = 'haustuer.jpg'): Promise<void> {
  const q = new URLSearchParams({ title: msg.title, message: msg.message, tags: msg.tags.join(','), filename });
  if (msg.priority) q.set('priority', String(msg.priority));
  const res = await fetchFn(`${baseUrl}/${encodeURIComponent(topic)}?${q}`, {
    method: 'PUT',
    body: new Uint8Array(jpeg),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`ntfy antwortet mit HTTP ${res.status}`);
}

/** Text beim Klingeln, z. B. „Heute um 14:32 Uhr“ */
/** Text nach dem abendlichen Prüfen des Garagentors */
export function garageMessage(e: GarageEvent): Message {
  if (e.result === 'closed') return { title: `${e.name} geschlossen`, message: `War um ${e.time} Uhr noch offen und wurde automatisch geschlossen.`, tags: ['door'] };
  if (e.result === 'still-open')
    return { title: `${e.name} ist noch offen!`, message: `Sollte um ${e.time} Uhr automatisch schließen, ist aber noch offen.`, tags: ['warning'], priority: 4 };
  return { title: `${e.name} nicht erreichbar`, message: `Um ${e.time} Uhr ließ sich nicht prüfen, ob das Tor zu ist.`, tags: ['warning'], priority: 4 };
}

export function doorbellMessage(at: Date, timeZone: string): Message {
  const time = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone }).format(at);
  return { title: 'Es klingelt an der Haustür', message: `${time} Uhr`, tags: ['bell'], priority: 4 };
}

interface SettingsRow {
  user_id: number;
  topic: string;
  rules: string;
}

/** Quelle der Daten für eine Erinnerung (Modul-ID) */
const SOURCE: Record<ReminderKind, string> = { waste: 'waste', birthdays: 'birthdays', calendar: 'calendar', todos: 'todos' };

export interface NotifyOptions {
  db: Db;
  config: Config;
  registry: ModuleRegistry;
  now: () => Date;
  /** Interne Ereignisse, hier: „doorbell“ beim Klingeln */
  bus?: EventEmitter;
  log: { warn: (obj: object, msg: string) => void; info: (obj: object, msg: string) => void };
  fetch?: Fetch;
  /** Für Tests: Versand an die Push-Dienste abfangen */
  pushFetch?: PushFetch;
}

/** Wie eine Nachricht zusätzlich in der Dashboard-App erscheint */
interface Extra {
  /** Pfad im Dashboard, der sich beim Antippen öffnet */
  url?: string;
  tag?: string;
  /** Bild als Pfad im Dashboard (für die App-Mitteilung) */
  image?: string;
  /** Bild als JPEG (für ntfy) */
  photo?: Buffer | null;
  urgent?: boolean;
}

export function registerNotifications(app: FastifyInstance, opts: NotifyOptions) {
  const { db, config, registry, now, log } = opts;
  const fetchFn: Fetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const pushFetch: PushFetch = opts.pushFetch ?? ((input, init) => fetch(input, init));

  /** Schlüssel für Web-Push: einmal erzeugen, dann dauerhaft (sonst gelten alle Abos nicht mehr) */
  let vapid: VapidKeys | null = null;
  const vapidKeys = (): VapidKeys => {
    if (vapid) return vapid;
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'vapid'").get() as { value: string } | undefined;
    if (row) return (vapid = JSON.parse(row.value) as VapidKeys);
    vapid = generateVapidKeys();
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('vapid', ?)").run(JSON.stringify(vapid));
    return vapid;
  };
  const pushSubject = config.publicUrl || 'https://familien-dashboard.invalid';

  interface SubRow {
    id: number;
    endpoint: string;
    p256dh: string;
    auth: string;
  }
  /** Abos der Person, deren Gerät noch angemeldet ist */
  const subsOf = (userId: number) =>
    db
      .prepare(
        `SELECT p.id, p.endpoint, p.p256dh, p.auth FROM push_subscriptions p JOIN sessions s ON s.token_hash = p.session_hash
         WHERE p.user_id = ? AND s.expires_at > ?`,
      )
      .all(userId, now().toISOString()) as unknown as SubRow[];

  /**
   * Eine Nachricht an eine Person: an ihre Geräte mit Mitteilungen in der App und – wenn eingeschaltet – an ntfy.
   * Wirft nur, wenn es Empfangswege gibt und keiner geklappt hat (dann später erneut versuchen,
   * ohne Doppelte auf einem Weg, der schon geklappt hat).
   */
  async function deliver(userId: number, msg: Message, extra: Extra = {}): Promise<{ ntfy: boolean; push: number }> {
    const row = db.prepare('SELECT * FROM notification_settings WHERE user_id = ?').get(userId) as SettingsRow | undefined;
    const useNtfy = row ? parseRules(row.rules).ntfy.enabled : false;
    const subs = subsOf(userId);
    let ok = 0;
    let failed = 0;
    let ntfyOk = false;
    if (row && useNtfy) {
      try {
        let sent = false;
        if (extra.photo) {
          try {
            await sendNtfyPhoto(fetchFn, config.notify.ntfyUrl, row.topic, msg, extra.photo);
            sent = true;
          } catch (err) {
            // z. B. Anhänge auf dem ntfy-Server abgeschaltet → wenigstens die Nachricht ohne Bild
            log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Bild nicht an ntfy verschickt, sende ohne Bild');
          }
        }
        if (!sent) await sendNtfy(fetchFn, config.notify.ntfyUrl, row.topic, msg);
        ok++;
        ntfyOk = true;
      } catch (err) {
        failed++;
        log.warn({ user: userId, err: err instanceof Error ? err.message : String(err) }, 'ntfy: Nachricht nicht verschickt');
      }
    }
    let pushed = 0;
    const content: PushContent = { title: msg.title, body: msg.message, tag: extra.tag, url: extra.url ?? '/', image: extra.image };
    for (const sub of subs) {
      try {
        const result = await sendPush(pushFetch, sub, content, vapidKeys(), pushSubject, extra.urgent ?? (msg.priority ?? 3) >= 4);
        if (result === 'gone') db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
        else {
          ok++;
          pushed++;
        }
      } catch (err) {
        failed++;
        log.warn({ user: userId, err: err instanceof Error ? err.message : String(err) }, 'App-Mitteilung nicht verschickt');
      }
    }
    if (failed > 0 && ok === 0) throw new Error('Kein Empfangsweg hat geklappt');
    return { ntfy: ntfyOk, push: pushed };
  }

  const settingsOf = (userId: number): SettingsRow => {
    const row = db.prepare('SELECT * FROM notification_settings WHERE user_id = ?').get(userId) as SettingsRow | undefined;
    if (row) return row;
    const created = { user_id: userId, topic: newTopic(), rules: JSON.stringify(DEFAULT_RULES) };
    db.prepare('INSERT INTO notification_settings (user_id, topic, rules, updated_at) VALUES (?, ?, ?, ?)').run(
      created.user_id,
      created.topic,
      created.rules,
      now().toISOString(),
    );
    return created;
  };

  const doorbellReady = () => registry.get('doorbell') !== undefined && registry.get('doorbell')?.status !== 'unconfigured';
  const garageReady = () =>
    registry.get('home') !== undefined && !!db.prepare("SELECT 1 FROM home_devices WHERE kind = 'garage' AND auto_close IS NOT NULL").get();
  /** Welche Hausgeräte gibt es? Danach richten sich die Schalter „Wäsche fertig“ und „Backofen“ */
  const applianceKinds = () => new Set((registry.get('appliances')?.data as AppliancesData | null | undefined)?.appliances.map((a) => a.kind) ?? []);
  const homeAllowed = (userId: number) => !!db.prepare("SELECT 1 FROM users WHERE id = ? AND (role = 'admin' OR home_access = 1)").get(userId);
  const view = (row: SettingsRow) => ({
    server: config.notify.ntfyUrl,
    topic: row.topic,
    rules: parseRules(row.rules),
    /** Ist eine Türklingel eingerichtet? Sonst blendet die Oberfläche die Einstellung aus. */
    doorbell: doorbellReady(),
    /** Gibt es ein Garagentor, das abends automatisch schließt? */
    garage: garageReady() && homeAllowed(row.user_id),
    /** Hausgeräte: Waschmaschine & Co. bzw. Backofen vorhanden? */
    laundry: ['washer', 'dryer', 'washerdryer', 'dishwasher'].some((k) => applianceKinds().has(k as never)),
    oven: applianceKinds().has('oven'),
    /** Mitteilungen in der Dashboard-App: Schlüssel fürs Abo und wie viele Geräte der Person sie bekommen */
    push: { publicKey: vapidKeys().publicKey, devices: subsOf(row.user_id).length },
  });

  // Mitteilungen in der App für dieses Gerät ein-/ausschalten (das Abo hängt an der Sitzung des Geräts)
  app.post('/api/me/push', async (req) => {
    const user = requireUser(req);
    const sub = validSubscription(req.body);
    if (!sub) throw badRequest('Ungültiges Abo für Mitteilungen.');
    const token = readCookie(req, SESSION_COOKIE)!;
    db.prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, session_hash, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, session_hash = excluded.session_hash`,
    ).run(user.id, sub.endpoint, sub.p256dh, sub.auth, hashToken(token), req.headers['user-agent']?.slice(0, 200) ?? null, now().toISOString());
    return view(settingsOf(user.id));
  });

  app.delete('/api/me/push', async (req) => {
    const user = requireUser(req);
    const endpoint = (req.body as Record<string, unknown> | null)?.endpoint;
    if (typeof endpoint === 'string') db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, user.id);
    return view(settingsOf(user.id));
  });

  app.get('/api/me/notifications', async (req) => view(settingsOf(requireUser(req).id)));

  app.put('/api/me/notifications', async (req) => {
    const user = requireUser(req);
    const rules = validRules((req.body as Record<string, unknown> | null)?.rules);
    settingsOf(user.id);
    db.prepare('UPDATE notification_settings SET rules = ?, updated_at = ? WHERE user_id = ?').run(
      JSON.stringify(rules),
      now().toISOString(),
      user.id,
    );
    return view(settingsOf(user.id));
  });

  // Neuer geheimer Kanal (falls der alte in falsche Hände geraten ist)
  app.post('/api/me/notifications/topic', async (req) => {
    const user = requireUser(req);
    settingsOf(user.id);
    db.prepare('UPDATE notification_settings SET topic = ?, updated_at = ? WHERE user_id = ?').run(newTopic(), now().toISOString(), user.id);
    return view(settingsOf(user.id));
  });

  app.post('/api/me/notifications/test', async (req) => {
    const user = requireUser(req);
    settingsOf(user.id);
    let result;
    try {
      result = await deliver(user.id, { title: 'Familien-Dashboard', message: `Hallo ${user.name}, die Erinnerungen kommen an. 👍`, tags: ['bell'] }, { tag: 'test' });
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Test-Erinnerung nicht verschickt');
      throw new HttpError(502, 'Die Erinnerung konnte gerade nicht verschickt werden. Bitte später erneut versuchen.');
    }
    if (!result.ntfy && !result.push) throw badRequest('Es ist noch kein Empfangsweg eingeschaltet (ntfy oder Mitteilungen in der App).');
    return { ok: true, ...result };
  });

  /** Einmal pro Minute: fällige Erinnerungen verschicken (jede höchstens einmal pro Tag). */
  async function tick(): Promise<void> {
    const at = now();
    const today = todayIn(config.timeZone, at);
    const minutes = toLocal(at.getTime(), config.timeZone).minutes;
    const rows = db.prepare('SELECT * FROM notification_settings').all() as unknown as SettingsRow[];
    const sentToday = db.prepare('SELECT 1 FROM notification_log WHERE user_id = ? AND kind = ? AND date = ?');
    const markSent = db.prepare('INSERT OR IGNORE INTO notification_log (user_id, kind, date, sent_at) VALUES (?, ?, ?, ?)');
    const refreshed = new Set<string>();

    for (const row of rows) {
      for (const kind of dueKinds(parseRules(row.rules), minutes)) {
        if (sentToday.get(row.user_id, kind, today)) continue;
        const source = SOURCE[kind];
        // Vor dem ersten Verschicken frische Daten holen
        if (!refreshed.has(source)) {
          refreshed.add(source);
          await registry.refresh(source);
        }
        const state = registry.get(source);
        if (!state || state.status === 'unconfigured') {
          markSent.run(row.user_id, kind, today, at.toISOString());
          continue;
        }
        if (state.data === null) continue; // Quelle noch nicht geladen → nächste Minute erneut
        const msg = compose(kind, { [kind]: state.data } as Sources, today, row.user_id);
        try {
          if (msg) await deliver(row.user_id, msg, { tag: kind, url: '/' });
          markSent.run(row.user_id, kind, today, at.toISOString());
        } catch (err) {
          // Nicht als verschickt markieren → nächste Minute neuer Versuch
          log.warn({ kind, err: err instanceof Error ? err.message : String(err) }, 'Erinnerung nicht verschickt');
        }
      }
    }
    db.prepare('DELETE FROM notification_log WHERE date < ?').run(addDaysIso(today, -30));
    await todoTick(at);
  }

  /** Erinnerungen an einzelne To-Dos (an die zugewiesene Person, sonst an die, die es angelegt hat). */
  async function todoTick(at: Date): Promise<void> {
    const todos = db
      .prepare(
        `SELECT id, title, note, due_date, due_time, reminders, assignee_id, created_by FROM todos
         WHERE done_at IS NULL AND due_date IS NOT NULL AND reminders IS NOT NULL`,
      )
      .all() as Record<string, unknown>[];
    const sentFor = db.prepare('SELECT offset_min FROM todo_reminder_log WHERE todo_id = ? AND due_at = ?');
    const mark = db.prepare('INSERT OR IGNORE INTO todo_reminder_log (todo_id, offset_min, due_at, sent_at) VALUES (?, ?, ?, ?)');

    for (const t of todos) {
      const offsets = parseReminders(t.reminders);
      if (!offsets.length) continue;
      const dueTime = (t.due_time as string | null) ?? null;
      const [h, m] = (dueTime ?? ALL_DAY_TIME).split(':').map(Number);
      const dueAtMs = fromLocal({ date: String(t.due_date), minutes: h * 60 + m }, config.timeZone);
      const dueAt = new Date(dueAtMs).toISOString();
      const sent = new Set((sentFor.all(Number(t.id), dueAt) as { offset_min: number }[]).map((r) => r.offset_min));
      const { send, mark: toMark } = dueTodoReminders(offsets, dueAtMs, at.getTime(), sent);
      if (send === null) continue;

      const recipient = (t.assignee_id ?? t.created_by) as number | null;
      try {
        // Ohne Empfänger nichts schicken, aber als erledigt merken
        if (recipient) {
          const msg = todoReminderMessage(
            { title: String(t.title), note: (t.note as string | null) ?? null, dueDate: String(t.due_date), dueTime },
            dueAtMs,
            at.getTime(),
            config.timeZone,
          );
          await deliver(recipient, msg, { tag: `todo-${t.id}`, url: '/' });
        }
        for (const o of toMark) mark.run(Number(t.id), o, dueAt, at.toISOString());
      } catch (err) {
        log.warn({ todo: Number(t.id), err: err instanceof Error ? err.message : String(err) }, 'To-Do-Erinnerung nicht verschickt');
      }
    }
  }

  /** Beim Klingeln sofort an alle, die das eingeschaltet haben – mit Bild, wenn die Kamera eins geliefert hat. */
  async function onRing(ring: RingEvent): Promise<void> {
    const rows = db.prepare('SELECT * FROM notification_settings').all() as unknown as SettingsRow[];
    const msg = doorbellMessage(ring.at, config.timeZone);
    const targets = rows.filter((row) => parseRules(row.rules).doorbell.enabled);
    if (!targets.length) {
      log.info({}, 'Klingeln: niemand hat die Erinnerung „Türklingel“ eingeschaltet');
      return;
    }
    await Promise.all(
      targets.map(async (row) => {
        try {
          const r = await deliver(row.user_id, msg, {
            photo: ring.photo,
            image: ring.photo ? `/api/doorbell/${ring.id}.jpg` : undefined,
            tag: 'doorbell',
            // Antippen öffnet das Bild groß (iPhone zeigt in Web-App-Mitteilungen keine Bilder)
            url: ring.photo ? '/#/klingel' : '/',
            urgent: true,
          });
          log.info({ user: row.user_id, photo: ring.photo !== null, ntfy: r.ntfy, app: r.push }, 'Klingel-Nachricht verschickt');
        } catch (err) {
          log.warn({ user: row.user_id, err: err instanceof Error ? err.message : String(err) }, 'Klingel-Nachricht nicht verschickt');
        }
      }),
    );
  }
  const ringListener = (ring: RingEvent) => void onRing(ring);
  opts.bus?.on('doorbell', ringListener);

  /** Garagentor abends geprüft: an alle, die „Garagentor“ eingeschaltet haben */
  async function onGarage(e: GarageEvent): Promise<void> {
    const rows = db.prepare('SELECT * FROM notification_settings').all() as unknown as SettingsRow[];
    const msg = garageMessage(e);
    const allowed = new Set((db.prepare("SELECT id FROM users WHERE role = 'admin' OR home_access = 1").all() as { id: number }[]).map((u) => Number(u.id)));
    for (const row of rows.filter((r) => parseRules(r.rules).garage.enabled && allowed.has(Number(r.user_id)))) {
      try {
        await deliver(row.user_id, msg, { tag: 'garage', url: '/#/zuhause', urgent: e.result !== 'closed' });
      } catch (err) {
        log.warn({ user: row.user_id, err: err instanceof Error ? err.message : String(err) }, 'Garagentor-Nachricht nicht verschickt');
      }
    }
  }
  const garageListener = (e: GarageEvent) => void onGarage(e);
  opts.bus?.on('garage', garageListener);

  /** Hausgeräte: an alle, die „Wäsche fertig“ bzw. „Backofen“ eingeschaltet haben */
  async function onAppliance(e: ApplianceEvent): Promise<void> {
    const rows = db.prepare('SELECT * FROM notification_settings').all() as unknown as SettingsRow[];
    const msg: Message = { title: e.title, message: e.message, tags: [e.rule === 'oven' ? 'fire' : 'basket'] };
    for (const row of rows.filter((r) => parseRules(r.rules)[e.rule].enabled)) {
      try {
        await deliver(row.user_id, msg, { tag: `appliance-${e.id}`, url: '/' });
      } catch (err) {
        log.warn({ user: row.user_id, err: err instanceof Error ? err.message : String(err) }, 'Hausgeräte-Nachricht nicht verschickt');
      }
    }
  }
  const applianceListener = (e: ApplianceEvent) => void onAppliance(e);
  opts.bus?.on('appliance', applianceListener);

  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick()
      .catch((err) => log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Erinnerungen: Fehler'))
      .finally(() => (running = false));
  }, 60_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    opts.bus?.off('doorbell', ringListener);
    opts.bus?.off('garage', garageListener);
    opts.bus?.off('appliance', applianceListener);
  });

  return { tick, onRing, onGarage, onAppliance };
}
