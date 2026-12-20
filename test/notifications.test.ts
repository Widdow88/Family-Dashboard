import { afterEach, describe, expect, it } from 'vitest';
import { compose, dueKinds, DEFAULT_RULES, newTopic, type Fetch } from '../server/notifications/index.ts';
import { testApp, withFamily } from './helpers.ts';

type TestApp = Awaited<ReturnType<typeof testApp>>;
let t: TestApp;
afterEach(async () => t?.close());

const person = { id: 2, name: 'Lena', color: '#ff9500' };

describe('Erinnerungstexte', () => {
  it('Müll: am Vorabend die Tonnen von morgen', () => {
    const waste = {
      next: [
        { date: '2026-12-21', days: 1, type: 'rest' as const, label: 'Restmüll' },
        { date: '2026-12-21', days: 1, type: 'bio' as const, label: 'Biotonne' },
        { date: '2027-01-07', days: 18, type: 'paper' as const, label: 'Papier' },
      ],
      reminder: null,
    };
    expect(compose('waste', { waste }, '2026-12-20', 1)).toEqual({
      title: 'Heute Abend rausstellen',
      message: 'Restmüll und Biotonne wird morgen abgeholt.',
      tags: ['wastebasket'],
    });
    expect(compose('waste', { waste }, '2026-12-22', 1)).toBeNull();
  });

  it('Geburtstage: nur die von heute, mit Alter', () => {
    const b = (name: string, nextDate: string, turns: number | null) => ({ name, nextDate, turns }) as never;
    const birthdays = { today: '2026-12-20', birthdays: [b('Oma', '2026-12-20', 80), b('Ben', '2026-12-20', null), b('Opa', '2027-01-03', 82)] };
    const msg = compose('birthdays', { birthdays }, '2026-12-20', 1);
    expect(msg?.title).toBe('Geburtstage heute');
    expect(msg?.message).toBe('Oma wird heute 80\nBen hat heute Geburtstag');
  });

  it('Termine: Übersicht des Tages', () => {
    const e = (title: string, start: string | null, end: string | null, allDay = false) => ({ title, start, end, allDay }) as never;
    const calendar = { calendars: [], days: [{ date: '2026-12-20', days: 0, events: [e('Skiurlaub', null, null, true), e('Elternabend', '19:30', '21:00')] }] };
    expect(compose('calendar', { calendar }, '2026-12-20', 1)?.message).toBe('ganztägig · Skiurlaub\n19:30–21:00 · Elternabend');
    expect(compose('calendar', { calendar }, '2026-12-21', 1)).toBeNull();
  });

  it('To-Dos: nur eigene, heute fällig oder überfällig', () => {
    const todo = (title: string, dueDate: string | null, assignee: typeof person | null) => ({ title, dueDate, assignee }) as never;
    const todos = {
      today: '2026-12-20',
      done: [],
      open: [todo('Zimmer aufräumen', '2026-12-20', person), todo('Müll trennen', '2026-12-18', person), todo('Später', '2026-12-24', person), todo('Fremd', '2026-12-20', null)],
    };
    expect(compose('todos', { todos }, '2026-12-20', 2)?.message).toBe('Zimmer aufräumen\nMüll trennen (überfällig)');
    expect(compose('todos', { todos }, '2026-12-20', 1)).toBeNull();
  });
});

describe('Zeitpunkt', () => {
  it('ab der eingestellten Uhrzeit, verpasste bis zu 3 Stunden danach', () => {
    const rules = { ...DEFAULT_RULES, waste: { enabled: true, time: '18:00' } };
    expect(dueKinds(rules, 17 * 60 + 59)).toEqual([]);
    expect(dueKinds(rules, 18 * 60)).toEqual(['waste']);
    expect(dueKinds(rules, 21 * 60)).toEqual(['waste']);
    expect(dueKinds(rules, 21 * 60 + 1)).toEqual([]);
    expect(dueKinds(DEFAULT_RULES, 18 * 60)).toEqual([]);
  });

  it('geheime Kanäle sind lang und für ntfy gültig', () => {
    const a = newTopic();
    expect(a).toMatch(/^familie-[A-Za-z0-9_-]{20}$/);
    expect(newTopic()).not.toBe(a);
  });
});

describe('Erinnerungen verschicken', () => {
  it('verschickt die Geburtstags-Erinnerung einmal am Morgen an den eigenen Kanal', async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const fetchStub: Fetch = async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response('{}', { status: 200 });
    };
    // 20.12.2026, 06:00 in Berlin
    t = await testApp({ now: new Date('2026-12-20T05:00:00Z'), notifyFetch: fetchStub });
    const { anna } = await withFamily(t);
    await t.app.inject({ method: 'POST', url: '/api/birthdays', headers: { cookie: anna }, payload: { name: 'Oma', date: '1946-12-20' } });

    const settings = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } })).json();
    expect(settings.server).toBe('https://ntfy.sh');
    const rules = { ...settings.rules, birthdays: { enabled: true, time: '07:00' } };
    expect((await t.app.inject({ method: 'PUT', url: '/api/me/notifications', headers: { cookie: anna }, payload: { rules } })).statusCode).toBe(200);

    await t.notifyTick();
    expect(sent).toHaveLength(0); // noch vor 7 Uhr

    t.setNow(new Date('2026-12-20T06:02:00Z')); // 07:02
    await t.notifyTick();
    await t.notifyTick();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://ntfy.sh');
    expect(sent[0].body).toMatchObject({ topic: settings.topic, title: 'Geburtstag heute', message: 'Oma wird heute 80' });

    t.setNow(new Date('2026-12-21T06:02:00Z')); // nächster Tag: kein Geburtstag
    await t.notifyTick();
    expect(sent).toHaveLength(1);
  });

  it('versucht es nach einem Fehler beim Versand erneut', async () => {
    let fail = true;
    let calls = 0;
    const fetchStub: Fetch = async () => {
      calls++;
      return new Response('', { status: fail ? 503 : 200 });
    };
    t = await testApp({ now: new Date('2026-12-20T06:02:00Z'), notifyFetch: fetchStub });
    const { anna } = await withFamily(t);
    await t.app.inject({ method: 'POST', url: '/api/birthdays', headers: { cookie: anna }, payload: { name: 'Oma', date: '12-20' } });
    const settings = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } })).json();
    await t.app.inject({ method: 'PUT', url: '/api/me/notifications', headers: { cookie: anna }, payload: { rules: { ...settings.rules, birthdays: { enabled: true, time: '07:00' } } } });
    await t.notifyTick();
    fail = false;
    await t.notifyTick();
    await t.notifyTick();
    expect(calls).toBe(2);
  });

  it('Einstellungen nur angemeldet, mit gültiger Uhrzeit; Test-Nachricht', async () => {
    const sent: string[] = [];
    t = await testApp({ notifyFetch: async (_u, init) => (sent.push(String(init?.body)), new Response('{}')) });
    const { anna, lena } = await withFamily(t);
    expect((await t.app.inject({ method: 'GET', url: '/api/me/notifications' })).statusCode).toBe(401);
    const a = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } })).json();
    const l = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: lena } })).json();
    expect(a.topic).not.toBe(l.topic);
    const bad = await t.app.inject({ method: 'PUT', url: '/api/me/notifications', headers: { cookie: anna }, payload: { rules: { ...a.rules, waste: { enabled: true, time: '25:00' } } } });
    expect(bad.statusCode).toBe(400);
    expect((await t.app.inject({ method: 'POST', url: '/api/me/notifications/test', headers: { cookie: anna } })).statusCode).toBe(200);
    expect(sent[0]).toContain(a.topic);
    const renewed = (await t.app.inject({ method: 'POST', url: '/api/me/notifications/topic', headers: { cookie: anna } })).json();
    expect(renewed.topic).not.toBe(a.topic);
  });
});
