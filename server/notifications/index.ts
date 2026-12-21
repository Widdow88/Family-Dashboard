import { randomBytes } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.ts';
import type { Db } from '../db/database.ts';
import type { ModuleRegistry } from '../core/module.ts';
import { HttpError, badRequest, requireUser } from '../core/http.ts';
import { todayIn } from '../core/dates.ts';
import { addDaysIso, fromLocal, toLocal } from '../core/recurrence.ts';
import type { WasteData } from '../modules/waste/index.ts';
import type { BirthdaysData } from '../modules/birthdays/index.ts';
import type { CalendarData } from '../modules/calendar/index.ts';
import { ALL_DAY_TIME, parseReminders, type TodosData } from '../modules/todos/index.ts';
import type { RingEvent } from '../modules/doorbell/index.ts';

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
};

export const DEFAULT_RULES: Rules = {
  waste: { enabled: false, time: '18:00' },
  birthdays: { enabled: false, time: '07:00' },
  calendar: { enabled: false, time: '07:00' },
  todos: { enabled: false, time: '07:00' },
  doorbell: { enabled: false },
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
}

export function registerNotifications(app: FastifyInstance, opts: NotifyOptions) {
  const { db, config, registry, now, log } = opts;
  const fetchFn: Fetch = opts.fetch ?? ((input, init) => fetch(input, init));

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
  const view = (row: SettingsRow) => ({
    server: config.notify.ntfyUrl,
    topic: row.topic,
    rules: parseRules(row.rules),
    /** Ist eine Türklingel eingerichtet? Sonst blendet die Oberfläche die Einstellung aus. */
    doorbell: doorbellReady(),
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
    const row = settingsOf(user.id);
    try {
      await sendNtfy(fetchFn, config.notify.ntfyUrl, row.topic, {
        title: 'Familien-Dashboard',
        message: `Hallo ${user.name}, die Erinnerungen kommen an. 👍`,
        tags: ['bell'],
      });
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Test-Erinnerung nicht verschickt');
      throw new HttpError(502, 'ntfy ist gerade nicht erreichbar. Bitte später erneut versuchen.');
    }
    return { ok: true };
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
          if (msg) await sendNtfy(fetchFn, config.notify.ntfyUrl, row.topic, msg);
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
    const topicOf = db.prepare('SELECT topic FROM notification_settings WHERE user_id = ?');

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
      const topic = recipient ? (topicOf.get(recipient) as { topic: string } | undefined)?.topic : undefined;
      try {
        // Ohne eingerichtete Erinnerungen (kein Kanal) nichts schicken, aber als erledigt merken
        if (topic) {
          const msg = todoReminderMessage(
            { title: String(t.title), note: (t.note as string | null) ?? null, dueDate: String(t.due_date), dueTime },
            dueAtMs,
            at.getTime(),
            config.timeZone,
          );
          await sendNtfy(fetchFn, config.notify.ntfyUrl, topic, msg);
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
          if (ring.photo) {
            try {
              await sendNtfyPhoto(fetchFn, config.notify.ntfyUrl, row.topic, msg, ring.photo);
              log.info({ user: row.user_id, photo: true }, 'Klingel-Nachricht verschickt');
              return;
            } catch (err) {
              // z. B. Anhänge auf dem ntfy-Server abgeschaltet → wenigstens die Nachricht ohne Bild
              log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Klingel-Bild nicht verschickt, sende ohne Bild');
            }
          }
          await sendNtfy(fetchFn, config.notify.ntfyUrl, row.topic, msg);
          log.info({ user: row.user_id, photo: false }, 'Klingel-Nachricht verschickt');
        } catch (err) {
          log.warn({ user: row.user_id, err: err instanceof Error ? err.message : String(err) }, 'Klingel-Nachricht nicht verschickt');
        }
      }),
    );
  }
  const ringListener = (ring: RingEvent) => void onRing(ring);
  opts.bus?.on('doorbell', ringListener);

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
  });

  return { tick, onRing };
}
