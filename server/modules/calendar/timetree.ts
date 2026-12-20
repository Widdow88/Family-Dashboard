/**
 * TimeTree – interne Web-API (die offizielle API wurde 12/2023 eingestellt).
 * Vorbild: „TimeTree-Exporter“ (eoleedi).
 *
 *  - PUT  /api/v1/auth/email/signin {uid, password, uuid}  → Cookie „_session_id“
 *  - GET  /api/v1/calendars?since=0                         → Kalender
 *  - GET  /api/v1/calendar/<id>/labels                      → Farben
 *  - GET  /api/v1/calendar/<id>/events/sync[?since=…]       → Termine (in Stücken: chunk/since)
 *
 * Nur lesend. Sitzung und Passwort verlassen dieses Modul nie.
 */
import { randomUUID } from 'node:crypto';
import { ModuleError } from '../../core/module.ts';

const BASE_URL = 'https://timetreeapp.com/api/v1';
const CLIENT = 'web/2.1.0/de';
const TIMEOUT_MS = 15_000;
/** Schutz gegen Endlosschleifen beim stückweisen Abruf */
const MAX_CHUNKS = 50;

export class TimeTreeError extends ModuleError {}

export interface TimeTreeCalendar {
  id: number;
  name: string;
}

export interface RawEvent {
  uuid: string;
  title: string;
  allDay: boolean;
  startAt: number;
  endAt: number;
  startTimezone: string;
  recurrences: string[];
  labelId: number | null;
  location: string;
  /** Bei geänderten Einzelterminen einer Serie: UUID der Serie */
  parentUuid: string | null;
  /** Geburtstage (type 1) und Memos (category 2) werden nicht angezeigt */
  hidden: boolean;
  deleted: boolean;
}

type FetchFn = typeof fetch;

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function parseEvent(raw: unknown): RawEvent | null {
  const e = rec(raw);
  const startAt = Number(e.start_at);
  if (typeof e.uuid !== 'string' || !Number.isFinite(startAt)) return null;
  const endAt = Number(e.end_at);
  let labelId: number | null = e.label_id == null ? null : Number(e.label_id);
  if (labelId === null) {
    const rel = rec(rec(rec(e.relationships).label).data).id;
    if (typeof rel === 'string' || typeof rel === 'number') labelId = Number(String(rel).split(',').pop());
  }
  return {
    uuid: e.uuid,
    title: String(e.title ?? '').trim() || '(ohne Titel)',
    allDay: Boolean(e.all_day),
    startAt,
    endAt: Number.isFinite(endAt) ? endAt : startAt,
    startTimezone: typeof e.start_timezone === 'string' && e.start_timezone ? e.start_timezone : 'UTC',
    recurrences: Array.isArray(e.recurrences) ? e.recurrences.filter((r): r is string => typeof r === 'string') : [],
    labelId: Number.isFinite(labelId) ? labelId : null,
    location: String(e.location ?? '').trim(),
    parentUuid: typeof e.recurring_uuid === 'string' && e.recurring_uuid ? e.recurring_uuid : typeof e.parent_id === 'string' && e.parent_id ? e.parent_id : null,
    hidden: Number(e.type) === 1 || Number(e.category) === 2,
    deleted: e.deactivated_at != null,
  };
}

export function formatColor(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return `#${value.toString(16).padStart(6, '0')}`;
  if (typeof value === 'string' && /^#?[0-9a-f]{6}$/i.test(value.trim())) return value.trim().startsWith('#') ? value.trim() : `#${value.trim()}`;
  return null;
}

export class TimeTreeClient {
  private email: string;
  private password: string;
  private fetchFn: FetchFn;
  private session: string | null = null;

  constructor(options: { email: string; password: string; fetch?: FetchFn }) {
    this.email = options.email;
    this.password = options.password;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  }

  private async send(method: string, path: string, json?: unknown): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Timetreea': CLIENT };
    if (this.session) headers.Cookie = `_session_id=${this.session}`;
    try {
      return await this.fetchFn(BASE_URL + path, {
        method,
        headers,
        body: json === undefined ? undefined : JSON.stringify(json),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new TimeTreeError('TimeTree ist nicht erreichbar.');
    }
  }

  async login(): Promise<void> {
    this.session = null;
    const res = await this.send('PUT', '/auth/email/signin', { uid: this.email, password: this.password, uuid: randomUUID().replace(/-/g, '') });
    if (!res.ok) {
      const code = rec(rec(await res.json().catch(() => null)).error).code;
      if (code === -702 || res.status === 401) throw new TimeTreeError('Anmeldung bei TimeTree abgelehnt – E-Mail und Passwort prüfen.');
      if (code === -495 || res.status === 429) throw new TimeTreeError('TimeTree lässt gerade keine Anmeldung zu – später erneut versuchen.');
      throw new TimeTreeError(`TimeTree-Anmeldung fehlgeschlagen (HTTP ${res.status}).`);
    }
    const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') ?? ''];
    const session = cookies.map((c) => /(?:^|[;,]\s*)_session_id=([^;]+)/.exec(c)?.[1]).find(Boolean);
    if (!session) throw new TimeTreeError('TimeTree hat keine Anmeldung bestätigt.');
    this.session = session;
  }

  /** Angemeldete GET-Anfrage; bei abgelaufener Sitzung einmal neu anmelden. */
  private async get(path: string): Promise<Record<string, unknown>> {
    if (!this.session) await this.login();
    let res = await this.send('GET', path);
    if (res.status === 401 || res.status === 403) {
      await this.login();
      res = await this.send('GET', path);
    }
    if (!res.ok) throw new TimeTreeError(`TimeTree antwortet mit HTTP ${res.status}.`);
    return rec(await res.json().catch(() => null));
  }

  async calendars(): Promise<TimeTreeCalendar[]> {
    const data = await this.get('/calendars?since=0');
    return (Array.isArray(data.calendars) ? data.calendars : [])
      .map(rec)
      .filter((c) => c.deactivated_at == null && c.id != null)
      .map((c) => ({ id: Number(c.id), name: String(c.name ?? '').trim() || 'Kalender' }));
  }

  async labels(calendarId: number): Promise<Map<number, string>> {
    const data = await this.get(`/calendar/${calendarId}/labels`);
    const map = new Map<number, string>();
    for (const l of (Array.isArray(data.calendar_labels) ? data.calendar_labels : []).map(rec)) {
      const color = formatColor(l.color);
      if (l.id != null && color) map.set(Number(String(l.id).split(',').pop()), color);
    }
    return map;
  }

  /** Alle Änderungen seit `since` (0/undefined = alles). Liefert den neuen Stand für den nächsten Abruf. */
  async sync(calendarId: number, since?: number): Promise<{ events: RawEvent[]; since: number }> {
    const events: RawEvent[] = [];
    let cursor = since;
    for (let i = 0; i < MAX_CHUNKS; i++) {
      const data = await this.get(`/calendar/${calendarId}/events/sync${cursor ? `?since=${cursor}` : ''}`);
      for (const raw of Array.isArray(data.events) ? data.events : []) {
        const e = parseEvent(raw);
        if (e) events.push(e);
      }
      const next = Number(data.since);
      if (Number.isFinite(next)) cursor = next;
      if (data.chunk !== true) break;
    }
    return { events, since: cursor ?? 0 };
  }
}
