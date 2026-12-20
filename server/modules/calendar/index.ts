import type { DashboardModule, ModuleContext } from '../../core/module.ts';
import { daysBetween, todayIn } from '../../core/dates.ts';
import { parseProps } from '../../core/ics.ts';
import { addDaysIso, expand, fromLocal, isValidTimeZone, parseIcsDateTime, parseRRule, toLocal } from '../../core/recurrence.ts';
import { TimeTreeClient, TimeTreeError, type RawEvent, type TimeTreeCalendar } from './timetree.ts';

export interface CalendarEvent {
  id: string;
  title: string;
  allDay: boolean;
  /** „HH:MM“ in der Familien-Zeitzone, null bei ganztägig oder wenn schon vor diesem Tag begonnen */
  start: string | null;
  end: string | null;
  /** Letzter Tag bei mehrtägigen Terminen */
  untilDate: string | null;
  location: string;
  color: string | null;
  calendar: string;
}

export interface CalendarDay {
  date: string;
  /** 0 = heute */
  days: number;
  events: CalendarEvent[];
}

export interface CalendarData {
  days: CalendarDay[];
  calendars: string[];
}

/** Wie viele Tage vorausgeschaut wird */
export const CALENDAR_DAYS = 14;
const MAX_EVENTS = 60;
const FULL_SYNC_MS = 24 * 60 * 60_000;

interface Occ {
  event: RawEvent;
  start: number;
  end: number;
  calendar: string;
  color: string | null;
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Zeitzone eines Termins: ganztägige Termine liegen bei TimeTree auf Mitternacht UTC. */
function zoneOf(e: RawEvent): string {
  if (e.allDay) return 'UTC';
  return isValidTimeZone(e.startTimezone) ? e.startTimezone : 'UTC';
}

/** Einzelne Vorkommen eines Termins (mit Wiederholung) im Zeitfenster. */
export function occurrences(e: RawEvent, windowStart: number, windowEnd: number): { start: number; end: number }[] {
  const duration = Math.max(0, e.endAt - e.startAt) + (e.allDay ? 86_400_000 : 0);
  const tz = zoneOf(e);
  const rruleLine = e.recurrences.find((r) => /^RRULE:/i.test(r));
  const rule = rruleLine ? parseRRule(rruleLine, tz) : null;
  if (!rule) {
    return e.startAt < windowEnd && e.startAt + Math.max(duration, 1) > windowStart ? [{ start: e.startAt, end: e.startAt + duration }] : [];
  }
  const exdates = new Set<string>();
  for (const p of parseProps(e.recurrences.filter((r) => /^EXDATE/i.test(r)).join('\n'))) {
    const exTz = p.params.TZID && isValidTimeZone(p.params.TZID) ? p.params.TZID : tz;
    for (const v of p.value.split(',')) {
      const ex = parseIcsDateTime(v, exTz);
      if (ex) exdates.add(ex.allDay ? ex.date : toLocal(ex.epochMs, tz).date);
    }
  }
  return expand(toLocal(e.startAt, tz), tz, rule, windowStart, windowEnd, duration, exdates).map((o) => ({ start: o.start, end: o.start + duration }));
}

/** Termine der nächsten Tage, nach Tag gruppiert. Laufende Termine erscheinen unter „heute“. */
export function buildCalendar(
  sources: { name: string; events: RawEvent[]; labels: Map<number, string> }[],
  timeZone: string,
  now: Date,
  daysAhead = CALENDAR_DAYS,
): CalendarData {
  const today = todayIn(timeZone, now);
  const windowStart = fromLocal({ date: today, minutes: 0 }, timeZone);
  const lastDay = addDaysIso(today, daysAhead - 1);
  const windowEnd = fromLocal({ date: addDaysIso(lastDay, 1), minutes: 0 }, timeZone);

  const occs: Occ[] = [];
  for (const src of sources) {
    const visible = src.events.filter((e) => !e.hidden && !e.deleted);
    // Geänderte Einzeltermine ersetzen den Serientermin am selben Tag
    const overrides = new Set(visible.filter((e) => e.parentUuid).map((e) => `${e.parentUuid}|${toLocal(e.startAt, zoneOf(e)).date}`));
    for (const e of visible) {
      for (const o of occurrences(e, windowStart, windowEnd)) {
        if (!e.parentUuid && overrides.has(`${e.uuid}|${toLocal(o.start, zoneOf(e)).date}`)) continue;
        occs.push({ event: e, start: o.start, end: o.end, calendar: src.name, color: e.labelId !== null ? (src.labels.get(e.labelId) ?? null) : null });
      }
    }
  }

  occs.sort((a, b) => a.start - b.start || Number(b.event.allDay) - Number(a.event.allDay) || a.event.title.localeCompare(b.event.title, 'de'));

  const byDay = new Map<string, CalendarEvent[]>();
  let count = 0;
  for (const o of occs) {
    if (count >= MAX_EVENTS) break;
    const e = o.event;
    // Ganztägig: Daten direkt (UTC-Mitternacht); sonst in Familien-Zeitzone
    const startDate = e.allDay ? toLocal(o.start, 'UTC').date : toLocal(o.start, timeZone).date;
    const endDate = e.allDay ? toLocal(o.end - 1, 'UTC').date : toLocal(Math.max(o.start, o.end - 1), timeZone).date;
    if (endDate < today) continue;
    const showOn = startDate < today ? today : startDate;
    if (showOn > lastDay) continue;
    const startedBefore = startDate < showOn;
    const item: CalendarEvent = {
      id: `${e.uuid}|${o.start}`,
      title: e.title,
      allDay: e.allDay,
      start: e.allDay || startedBefore ? null : hhmm(toLocal(o.start, timeZone).minutes),
      end: e.allDay || endDate !== showOn || o.end === o.start ? null : hhmm(toLocal(o.end, timeZone).minutes),
      untilDate: endDate > showOn ? endDate : null,
      location: e.location,
      color: o.color,
      calendar: o.calendar,
    };
    const list = byDay.get(showOn) ?? [];
    list.push(item);
    byDay.set(showOn, list);
    count++;
  }

  const days = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, events]) => ({
      date,
      days: daysBetween(today, date),
      // Ganztägige zuerst, dann nach Uhrzeit
      events: events.sort((a, b) => Number(b.allDay || !a.start) - Number(a.allDay || !b.start) || (a.start ?? '').localeCompare(b.start ?? '')),
    }));
  return { days, calendars: sources.map((s) => s.name) };
}

/** Zwischenstand: Termine je Kalender werden inkrementell abgeglichen, einmal täglich komplett. */
interface CalendarState {
  calendar: TimeTreeCalendar;
  labels: Map<number, string>;
  events: Map<string, RawEvent>;
  since: number;
  fullAt: number;
}

let shared: { key: string; client: TimeTreeClient; calendars: CalendarState[] | null; listedAt: number } | null = null;

export function pickCalendars(all: TimeTreeCalendar[], filter: string): TimeTreeCalendar[] {
  const wanted = filter
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return wanted.length ? all.filter((c) => wanted.includes(c.name.toLowerCase())) : all;
}

export async function syncCalendars(client: TimeTreeClient, states: CalendarState[], now: number): Promise<void> {
  for (const s of states) {
    const full = now - s.fullAt > FULL_SYNC_MS;
    const { events, since } = await client.sync(s.calendar.id, full ? undefined : s.since);
    if (full) {
      s.events.clear();
      s.fullAt = now;
      s.labels = await client.labels(s.calendar.id).catch(() => s.labels);
    }
    for (const e of events) {
      if (e.deleted) s.events.delete(e.uuid);
      else s.events.set(e.uuid, e);
    }
    s.since = since;
  }
}

async function load(ctx: ModuleContext): Promise<CalendarData> {
  const { email, password, calendars: filter } = ctx.config.timetree;
  const key = `${email}\u0000${password}\u0000${filter}`;
  if (!shared || shared.key !== key) shared = { key, client: new TimeTreeClient({ email, password }), calendars: null, listedAt: 0 };
  const s = shared;
  const now = ctx.now().getTime();

  if (!s.calendars || now - s.listedAt > FULL_SYNC_MS) {
    const all = await s.client.calendars();
    const picked = pickCalendars(all, filter);
    if (!all.length) throw new TimeTreeError('Im TimeTree-Konto gibt es keinen Kalender.');
    if (!picked.length) throw new TimeTreeError('Kein TimeTree-Kalender mit diesem Namen (TIMETREE_CALENDARS prüfen).');
    const old = new Map((s.calendars ?? []).map((c) => [c.calendar.id, c]));
    s.calendars = picked.map((c) => old.get(c.id) ?? { calendar: c, labels: new Map(), events: new Map(), since: 0, fullAt: 0 });
    s.listedAt = now;
  }
  await syncCalendars(s.client, s.calendars, now);
  return buildCalendar(
    s.calendars.map((c) => ({ name: c.calendar.name, events: [...c.events.values()], labels: c.labels })),
    ctx.config.timeZone,
    ctx.now(),
  );
}

export const calendarModule: DashboardModule<CalendarData> = {
  id: 'calendar',
  title: 'Termine',
  intervalMs: 5 * 60_000,
  staleAfterMs: 60 * 60_000,
  isConfigured: (ctx) =>
    ctx.config.timetree.email && ctx.config.timetree.password ? true : 'TimeTree-Zugang fehlt: TIMETREE_EMAIL und TIMETREE_PASSWORD einstellen.',
  load,
};
