import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.ts';
import type { Db } from '../db/database.ts';
import type { ModuleRegistry } from '../core/module.ts';
import { HttpError, badRequest, requireUser } from '../core/http.ts';
import { todayIn } from '../core/dates.ts';
import { addDaysIso, toLocal } from '../core/recurrence.ts';
import type { WasteData } from '../modules/waste/index.ts';
import type { BirthdaysData } from '../modules/birthdays/index.ts';
import type { CalendarData } from '../modules/calendar/index.ts';
import type { TodosData } from '../modules/todos/index.ts';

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

export type Rules = Record<ReminderKind, Rule>;

export const DEFAULT_RULES: Rules = {
  waste: { enabled: false, time: '18:00' },
  birthdays: { enabled: false, time: '07:00' },
  calendar: { enabled: false, time: '07:00' },
  todos: { enabled: false, time: '07:00' },
};

/** Verpasste Erinnerungen (z. B. Container-Neustart) werden bis zu so lange danach noch verschickt. */
const CATCH_UP_MINUTES = 180;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface Message {
  title: string;
  message: string;
  tags: string[];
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
  return Object.fromEntries(KINDS.map((k) => [k, { ...DEFAULT_RULES[k], ...(stored[k] ?? {}) }])) as Rules;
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
  return rules;
}

/** Geheimer Kanalname: nicht zu erraten, nur Zeichen, die ntfy erlaubt. */
export function newTopic(): string {
  return `familie-${randomBytes(15).toString('base64url')}`;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function sendNtfy(fetchFn: Fetch, baseUrl: string, topic: string, msg: Message): Promise<void> {
  const res = await fetchFn(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title: msg.title, message: msg.message, tags: msg.tags }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`ntfy antwortet mit HTTP ${res.status}`);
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

  const view = (row: SettingsRow) => ({ server: config.notify.ntfyUrl, topic: row.topic, rules: parseRules(row.rules) });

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
  }

  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick()
      .catch((err) => log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Erinnerungen: Fehler'))
      .finally(() => (running = false));
  }, 60_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));

  return { tick };
}
