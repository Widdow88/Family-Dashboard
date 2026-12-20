/**
 * Zeitzonen und Wiederholungsregeln (RFC 5545 RRULE) – ohne Fremdbibliothek.
 * Unterstützt das, was Familienkalender und Abfuhrkalender tatsächlich nutzen:
 * FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT, UNTIL, BYDAY (auch „2MO“, „-1FR“),
 * BYMONTHDAY, BYMONTH sowie EXDATE. Gerechnet wird in Wanduhrzeit der Termin-Zeitzone,
 * damit „jeden Montag 8 Uhr“ auch nach der Zeitumstellung 8 Uhr bleibt.
 */

export interface LocalDateTime {
  /** YYYY-MM-DD */
  date: string;
  /** Minuten seit Mitternacht */
  minutes: number;
}

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    partsCache.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** Zeitpunkt → Datum und Uhrzeit in einer Zeitzone. */
export function toLocal(epochMs: number, timeZone: string): LocalDateTime {
  const p = Object.fromEntries(formatter(timeZone).formatToParts(new Date(epochMs)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** Datum und Uhrzeit in einer Zeitzone → Zeitpunkt (bei Lücken der Zeitumstellung die nächste gültige Zeit). */
export function fromLocal(local: LocalDateTime, timeZone: string): number {
  const [y, m, d] = local.date.split('-').map(Number);
  const asUtc = Date.UTC(y, m - 1, d, 0, local.minutes);
  let guess = asUtc;
  for (let i = 0; i < 3; i++) {
    const seen = toLocal(guess, timeZone);
    const [sy, sm, sd] = seen.date.split('-').map(Number);
    const diff = asUtc - Date.UTC(sy, sm - 1, sd, 0, seen.minutes);
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/** Datumsrechnung auf YYYY-MM-DD (kalendarisch, ohne Zeitzonen). */
export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function weekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function iso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface RRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  /** Letzter erlaubter Termin-Beginn (Zeitpunkt in ms) */
  until: number | null;
  /** [Ordinal (0 = jeder), Wochentag 0–6] */
  byDay: [number, number][];
  byMonthDay: number[];
  byMonth: number[];
}

/**
 * Wert einer ICS-Zeitangabe: „20271231“, „20271231T080000“ oder „20271231T080000Z“.
 * Ohne Z gilt die übergebene Zeitzone.
 */
export function parseIcsDateTime(value: string, timeZone: string): { epochMs: number; allDay: boolean; date: string } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined) return { epochMs: fromLocal({ date, minutes: 0 }, timeZone), allDay: true, date };
  const minutes = Number(m[4]) * 60 + Number(m[5]);
  if (m[7]) {
    const epochMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
    return { epochMs, allDay: false, date: toLocal(epochMs, timeZone).date };
  }
  return { epochMs: fromLocal({ date, minutes }, timeZone), allDay: false, date };
}

/** „FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=…“ (mit oder ohne „RRULE:“) → Regel; unbekannte Frequenzen → null. */
export function parseRRule(text: string, timeZone: string): RRule | null {
  const body = text.replace(/^RRULE:/i, '').trim();
  const parts = Object.fromEntries(
    body
      .split(';')
      .map((p) => p.split('='))
      .filter((kv) => kv.length === 2)
      .map(([k, v]) => [k.toUpperCase(), v.toUpperCase()]),
  );
  const freq = parts.FREQ;
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  const until = parts.UNTIL ? parseIcsDateTime(parts.UNTIL, timeZone) : null;
  const list = (v: string | undefined) => (v ? v.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0) : []);
  return {
    freq,
    interval: Math.max(1, Number(parts.INTERVAL) || 1),
    count: parts.COUNT ? Math.max(1, Number(parts.COUNT) || 1) : null,
    // Ganztägiges UNTIL schließt den ganzen Tag ein
    until: until ? (until.allDay ? until.epochMs + 86_399_000 : until.epochMs) : null,
    byDay: (parts.BYDAY ? parts.BYDAY.split(',') : [])
      .map((d: string) => /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d))
      .filter((x): x is RegExpExecArray => x !== null)
      .map((x) => [Number(x[1] ?? 0), WEEKDAYS.indexOf(x[2])] as [number, number]),
    byMonthDay: list(parts.BYMONTHDAY),
    byMonth: list(parts.BYMONTH).filter((n) => n >= 1 && n <= 12),
  };
}

/** Tage eines Monats, die zu BYDAY passen (mit Ordinal: 1 = erster, -1 = letzter). */
function monthDaysByWeekday(year: number, month: number, byDay: [number, number][]): number[] {
  const len = daysInMonth(year, month);
  const out = new Set<number>();
  for (const [ord, wd] of byDay) {
    const matches: number[] = [];
    for (let d = 1; d <= len; d++) if (weekday(iso(year, month, d)) === wd) matches.push(d);
    if (ord === 0) matches.forEach((d) => out.add(d));
    else {
      const pick = ord > 0 ? matches[ord - 1] : matches[matches.length + ord];
      if (pick) out.add(pick);
    }
  }
  return [...out];
}

function resolveMonthDays(year: number, month: number, byMonthDay: number[]): number[] {
  const len = daysInMonth(year, month);
  return byMonthDay.map((d) => (d > 0 ? d : len + d + 1)).filter((d) => d >= 1 && d <= len);
}

/** Kandidaten-Daten einer Periode (Tag, Woche, Monat oder Jahr), aufsteigend. */
function periodDates(rule: RRule, periodStart: string, dtstart: string): string[] {
  const [y, m] = periodStart.split('-').map(Number);
  const [, sm, sd] = dtstart.split('-').map(Number);
  let dates: string[] = [];
  switch (rule.freq) {
    case 'DAILY':
      dates = [periodStart];
      break;
    case 'WEEKLY': {
      // Woche beginnt montags (WKST=MO, Standard in Deutschland und bei TimeTree)
      const wds = rule.byDay.length ? rule.byDay.map(([, wd]) => wd) : [weekday(dtstart)];
      for (let i = 0; i < 7; i++) {
        const day = addDaysIso(periodStart, i);
        if (wds.includes(weekday(day))) dates.push(day);
      }
      break;
    }
    case 'MONTHLY': {
      let days: number[];
      if (rule.byMonthDay.length) days = resolveMonthDays(y, m, rule.byMonthDay);
      else if (rule.byDay.length) days = monthDaysByWeekday(y, m, rule.byDay);
      else days = sd <= daysInMonth(y, m) ? [sd] : [];
      dates = days.map((day) => iso(y, m, day));
      break;
    }
    case 'YEARLY': {
      const months = rule.byMonth.length ? rule.byMonth : [sm];
      for (const month of months) {
        let days: number[];
        if (rule.byMonthDay.length) days = resolveMonthDays(y, month, rule.byMonthDay);
        else if (rule.byDay.length) days = monthDaysByWeekday(y, month, rule.byDay);
        else days = sd <= daysInMonth(y, month) ? [sd] : [];
        dates.push(...days.map((day) => iso(y, month, day)));
      }
      break;
    }
  }
  if (rule.byMonth.length && rule.freq !== 'YEARLY') dates = dates.filter((x) => rule.byMonth.includes(Number(x.slice(5, 7))));
  return [...new Set(dates)].sort();
}

function nextPeriod(rule: RRule, periodStart: string): string {
  const [y, m] = periodStart.split('-').map(Number);
  switch (rule.freq) {
    case 'DAILY':
      return addDaysIso(periodStart, rule.interval);
    case 'WEEKLY':
      return addDaysIso(periodStart, 7 * rule.interval);
    case 'MONTHLY': {
      const total = (m - 1 + rule.interval) + y * 12;
      return iso(Math.floor(total / 12), (total % 12) + 1, 1);
    }
    case 'YEARLY':
      return iso(y + rule.interval, 1, 1);
  }
}

function firstPeriod(rule: RRule, dtstart: string): string {
  if (rule.freq === 'WEEKLY') return addDaysIso(dtstart, -((weekday(dtstart) + 6) % 7));
  if (rule.freq === 'MONTHLY') return `${dtstart.slice(0, 7)}-01`;
  if (rule.freq === 'YEARLY') return `${dtstart.slice(0, 4)}-01-01`;
  return dtstart;
}

export interface Occurrence {
  /** Beginn als Zeitpunkt (ms) */
  start: number;
  /** Lokales Datum in der Termin-Zeitzone */
  date: string;
}

/**
 * Alle Vorkommen einer Serie, die vor `windowEnd` beginnen und nach `windowStart` enden.
 * `durationMs` wird gebraucht, damit laufende Termine (z. B. mehrtägig) mitkommen.
 */
export function expand(
  start: LocalDateTime,
  timeZone: string,
  rule: RRule,
  windowStart: number,
  windowEnd: number,
  durationMs: number,
  exdates: Set<string> = new Set(),
): Occurrence[] {
  const out: Occurrence[] = [];
  let produced = 0;
  let period = firstPeriod(rule, start.date);
  // Schutz vor Endlosschleifen (z. B. täglich über Jahrzehnte)
  for (let guard = 0; guard < 20_000; guard++) {
    for (const date of periodDates(rule, period, start.date)) {
      if (date < start.date) continue;
      const at = fromLocal({ date, minutes: start.minutes }, timeZone);
      if (rule.until !== null && at > rule.until) return out;
      produced++;
      if (rule.count !== null && produced > rule.count) return out;
      if (at >= windowEnd) return out;
      if (at + Math.max(durationMs, 1) > windowStart && !exdates.has(date)) out.push({ start: at, date });
    }
    period = nextPeriod(rule, period);
  }
  return out;
}
