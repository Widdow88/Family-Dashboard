/**
 * Kleiner ICS-Leser (RFC 5545) für Abfuhrkalender: VEVENTs mit Beginn, Titel und Wiederholung.
 * Rechnet Wiederholungen in einem Zeitfenster aus.
 */
import { addDaysIso, expand, isValidTimeZone, parseIcsDateTime, parseRRule, toLocal } from './recurrence.ts';

export interface IcsEvent {
  uid: string;
  summary: string;
  description: string;
  /** Datum in der Familien-Zeitzone */
  date: string;
  allDay: boolean;
  start: number;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function unescapeText(v: string): string {
  return v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();
}

/** Zeilen entfalten (Fortsetzungszeilen beginnen mit Leerzeichen/Tab) und in Eigenschaften zerlegen. */
export function parseProps(text: string): Prop[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const props: Prop[] = [];
  for (const line of lines) {
    const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (colon < 1) continue;
    const [name, ...paramParts] = line.slice(0, colon).split(';');
    const params: Record<string, string> = {};
    for (const p of paramParts) {
      const eq = p.indexOf('=');
      if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
    }
    props.push({ name: name.toUpperCase(), params, value: line.slice(colon + 1) });
  }
  return props;
}

/** Termine aus einer ICS-Datei, die im Fenster [from, to] (Daten, inklusiv) liegen. */
export function eventsBetween(text: string, timeZone: string, from: string, to: string): IcsEvent[] {
  const props = parseProps(text);
  const out: IcsEvent[] = [];
  const windowStart = parseIcsDateTime(from.replace(/-/g, ''), timeZone)!.epochMs;
  const windowEnd = parseIcsDateTime(addDaysIso(to, 1).replace(/-/g, ''), timeZone)!.epochMs;

  let current: Prop[] | null = null;
  for (const prop of props) {
    if (prop.name === 'BEGIN' && prop.value.toUpperCase() === 'VEVENT') current = [];
    else if (prop.name === 'END' && prop.value.toUpperCase() === 'VEVENT') {
      if (current) out.push(...expandEvent(current, timeZone, windowStart, windowEnd));
      current = null;
    } else if (current) current.push(prop);
  }

  // Geänderte Einzeltermine (RECURRENCE-ID) ersetzen den Serientermin am selben Tag
  const overridden = new Set(out.filter((e) => e.uid.includes('#override')).map((e) => `${e.uid.split('#')[0]}|${e.date}`));
  return out
    .filter((e) => e.uid.includes('#override') || !overridden.has(`${e.uid}|${e.date}`))
    .map((e) => ({ ...e, uid: e.uid.split('#')[0] }))
    .sort((a, b) => a.start - b.start || a.summary.localeCompare(b.summary, 'de'));
}

function expandEvent(props: Prop[], timeZone: string, windowStart: number, windowEnd: number): IcsEvent[] {
  const get = (name: string) => props.find((p) => p.name === name);
  const dtstartProp = get('DTSTART');
  if (!dtstartProp) return [];
  const tz = dtstartProp.params.TZID && isValidTimeZone(dtstartProp.params.TZID) ? dtstartProp.params.TZID : timeZone;
  const start = parseIcsDateTime(dtstartProp.value, tz);
  if (!start) return [];
  const dtend = get('DTEND') ? parseIcsDateTime(get('DTEND')!.value, tz) : null;
  const duration = dtend ? Math.max(0, dtend.epochMs - start.epochMs) : start.allDay ? 86_400_000 : 0;
  if (get('STATUS')?.value.toUpperCase() === 'CANCELLED') return [];

  const recurrenceId = get('RECURRENCE-ID');
  const base = {
    uid: (get('UID')?.value ?? `${start.epochMs}-${get('SUMMARY')?.value ?? ''}`) + (recurrenceId ? '#override' : ''),
    summary: unescapeText(get('SUMMARY')?.value ?? ''),
    description: unescapeText(get('DESCRIPTION')?.value ?? ''),
    allDay: start.allDay,
  };
  const local = { date: start.date, minutes: start.allDay ? 0 : toLocal(start.epochMs, tz).minutes };
  const toEvent = (at: number, date: string): IcsEvent => ({ ...base, start: at, date: start.allDay ? date : toLocal(at, timeZone).date });

  const exdates = new Set<string>();
  for (const p of props.filter((x) => x.name === 'EXDATE')) {
    const exTz = p.params.TZID && isValidTimeZone(p.params.TZID) ? p.params.TZID : tz;
    for (const v of p.value.split(',')) {
      const ex = parseIcsDateTime(v, exTz);
      if (ex) exdates.add(ex.allDay ? ex.date : toLocal(ex.epochMs, tz).date);
    }
  }

  const rrule = get('RRULE');
  const rule = rrule && !recurrenceId ? parseRRule(rrule.value, tz) : null;
  if (rule) {
    return expand(local, tz, rule, windowStart, windowEnd, duration, exdates).map((o) => toEvent(o.start, o.date));
  }
  const extra = props
    .filter((p) => p.name === 'RDATE')
    .flatMap((p) => p.value.split(','))
    .map((v) => parseIcsDateTime(v, tz))
    .filter((x): x is NonNullable<typeof x> => x !== null);
  return [start, ...extra]
    .filter((s) => s.epochMs < windowEnd && s.epochMs + Math.max(duration, 1) > windowStart && !exdates.has(s.date))
    .map((s) => toEvent(s.epochMs, s.date));
}
