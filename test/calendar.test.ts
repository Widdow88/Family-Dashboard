import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TimeTreeClient, formatColor, parseEvent } from '../server/modules/calendar/timetree.ts';
import { buildCalendar, calendarModule, pickCalendars, syncCalendars } from '../server/modules/calendar/index.ts';
import { testApp } from './helpers.ts';

const fx = JSON.parse(readFileSync(new URL('./fixtures/timetree-events.json', import.meta.url), 'utf8'));
const TZ = 'Europe/Berlin';
const now = new Date('2026-12-20T10:00:00+01:00');
const labels = new Map([
  [1, '#2ecc87'],
  [2, '#f36c6c'],
]);

/** Nachgebauter TimeTree-Server. */
function fakeTimeTree(options: { loginCode?: number; events?: unknown[] } = {}) {
  const seen: { method: string; url: string; cookie?: string; body?: unknown }[] = [];
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ method: init?.method ?? 'GET', url, cookie: headers.Cookie, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith('/auth/email/signin')) {
      if (options.loginCode) return json(401, { error: { code: options.loginCode } });
      return json(200, { user: {} }, { 'set-cookie': '_session_id=sess123; path=/; HttpOnly' });
    }
    if (headers.Cookie !== '_session_id=sess123') return json(401, {});
    if (url.endsWith('/calendars?since=0'))
      return json(200, {
        calendars: [
          { id: 11, name: 'Familie', alias_code: 'abc', deactivated_at: null },
          { id: 12, name: 'Alt', deactivated_at: 1600000000000 },
          { id: 13, name: 'Arbeit Papa', deactivated_at: null },
        ],
      });
    if (url.endsWith('/calendar/11/labels')) return json(200, { calendar_labels: [{ id: '11,1', color: '#2ecc87' }, { id: 2, color: 15953004 }] });
    if (url.endsWith('/calendar/11/events/sync')) return json(200, { events: (options.events ?? fx.events).slice(0, 4), chunk: true, since: 100 });
    if (url.endsWith('/calendar/11/events/sync?since=100')) return json(200, { events: (options.events ?? fx.events).slice(4), chunk: false, since: 200 });
    if (url.endsWith('/calendar/11/events/sync?since=200'))
      return json(200, { events: [{ ...fx.events[0], deactivated_at: 1766300000000 }], chunk: false, since: 300 });
    return json(404, {});
  }) as typeof fetch;
  return { fetchFn, seen };
}

afterEach(() => vi.unstubAllGlobals());

describe('TimeTree-Termine aufbereiten', () => {
  const events = fx.events.map(parseEvent);

  it('zeigt die nächsten Tage mit Serien, Ausnahmen und mehrtägigen Terminen', () => {
    const data = buildCalendar([{ name: 'Familie', events, labels }], TZ, now);
    const view = data.days.map((d) => ({
      date: d.date,
      days: d.days,
      events: d.events.map((e) => [e.title, e.start, e.end, e.untilDate, e.color].filter((x) => x !== null).join(' ')),
    }));
    expect(view).toEqual([
      // Skiurlaub läuft schon seit dem 19. und geht bis zum 22.
      { date: '2026-12-20', days: 0, events: ['Skiurlaub 2026-12-22'] },
      { date: '2026-12-22', days: 2, events: ['Zahnarzt Lena 10:00 11:00 #f36c6c', 'Schwimmen 18:00 19:00 #2ecc87'] },
      { date: '2026-12-24', days: 4, events: ['Weihnachten bei Oma 2026-12-25'] },
      // 29.12.: Serientermin entfällt (EXDATE), dafür der geänderte Einzeltermin
      { date: '2026-12-29', days: 9, events: ['Schwimmen (Halle B) 19:00 20:00'] },
    ]);
    // Geburtstage (eigene Liste im Dashboard), Memos und gelöschte Termine erscheinen nicht
    const titles = data.days.flatMap((d) => d.events.map((e) => e.title));
    expect(titles).not.toContain('Opa Geburtstag');
    expect(titles).not.toContain('Notiz');
    expect(titles).not.toContain('Abgesagt');
  });

  it('liest Farben und wählt Kalender nach Namen', () => {
    expect(formatColor(15953004)).toBe('#f36c6c');
    expect(formatColor('2ecc87')).toBe('#2ecc87');
    expect(formatColor('rot')).toBeNull();
    const cals = [
      { id: 1, name: 'Familie' },
      { id: 2, name: 'Arbeit Papa' },
    ];
    expect(pickCalendars(cals, 'familie')).toEqual([{ id: 1, name: 'Familie' }]);
    expect(pickCalendars(cals, '')).toHaveLength(2);
  });
});

describe('TimeTree-Abruf', () => {
  it('meldet sich an, holt Termine stückweise und gleicht danach nur Änderungen ab', async () => {
    const server = fakeTimeTree();
    const client = new TimeTreeClient({ email: 'familie@example.org', password: 'geheim', fetch: server.fetchFn });
    const cals = await client.calendars();
    expect(cals).toEqual([
      { id: 11, name: 'Familie' },
      { id: 13, name: 'Arbeit Papa' },
    ]);
    const login = server.seen[0];
    expect(login.method).toBe('PUT');
    expect(login.body).toMatchObject({ uid: 'familie@example.org', password: 'geheim' });

    const state = [{ calendar: cals[0], labels: new Map<number, string>(), events: new Map(), since: 0, fullAt: 0 }];
    const t0 = now.getTime();
    await syncCalendars(client, state, t0);
    expect(state[0].events.size).toBe(7); // e8 ist gelöscht
    expect(state[0].since).toBe(200);
    expect(state[0].labels).toEqual(labels);

    // Nächster Abruf: nur Änderungen – e1 wurde gelöscht
    await syncCalendars(client, state, t0 + 5 * 60_000);
    expect(state[0].events.has('e1')).toBe(false);
    expect(state[0].since).toBe(300);
    expect(server.seen.filter((s) => s.url.endsWith('/signin'))).toHaveLength(1);
  });

  it('meldet falsches Passwort verständlich', async () => {
    const client = new TimeTreeClient({ email: 'a@b.de', password: 'x', fetch: fakeTimeTree({ loginCode: -702 }).fetchFn });
    await expect(client.calendars()).rejects.toThrow('Anmeldung bei TimeTree abgelehnt');
  });

  it('liefert die Kachel-Daten über das Modul', async () => {
    vi.stubGlobal('fetch', fakeTimeTree().fetchFn);
    const t = await testApp({ modules: [calendarModule], now, env: { TIMETREE_EMAIL: 'modul@example.org', TIMETREE_PASSWORD: 'geheim', TIMETREE_CALENDARS: 'Familie' } });
    const res = (await t.app.inject({ url: '/api/modules/calendar' })).json();
    expect(res.status).toBe('ok');
    expect(res.data.calendars).toEqual(['Familie']);
    expect(res.data.days[0].events[0].title).toBe('Skiurlaub');
    await t.close();
  });
});
