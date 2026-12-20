import { afterEach, describe, expect, it } from 'vitest';
import { compose, dueKinds, DEFAULT_RULES, newTopic, type Fetch } from '../server/notifications/index.ts';
import { testApp, withFamily } from './helpers.ts';

type TestApp = Awaited<ReturnType<typeof testApp>>;
let t: TestApp;
afterEach(async () => {
  await t?.close();
  t = undefined as unknown as TestApp;
});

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

import { dueTodoReminders, todoReminderMessage } from '../server/notifications/index.ts';

describe('To-Do-Erinnerungen', () => {
  const due = Date.parse('2026-12-20T13:00:00Z'); // 14:00 in Berlin
  const min = 60_000;

  it('wählt die fällige Erinnerung und schickt bei mehreren nur eine', () => {
    expect(dueTodoReminders([60, 10], due, due - 61 * min, new Set())).toEqual({ send: null, mark: [] });
    expect(dueTodoReminders([60, 10], due, due - 60 * min, new Set())).toEqual({ send: 60, mark: [60] });
    expect(dueTodoReminders([60, 10], due, due - 30 * min, new Set([60]))).toEqual({ send: null, mark: [] });
    // Kurzfristig angelegt: 1 h und 10 min schon vorbei → eine Nachricht
    expect(dueTodoReminders([60, 10], due, due - 5 * min, new Set())).toEqual({ send: 10, mark: [10, 60] });
    // Nach der Fälligkeit keine „vorher“-Erinnerung mehr
    expect(dueTodoReminders([60, 10], due, due + min, new Set())).toEqual({ send: null, mark: [] });
    // „Am Tag“ (0) darf bis zu 3 Stunden nachgeholt werden
    expect(dueTodoReminders([0], due, due + 2 * 60 * min, new Set())).toEqual({ send: 0, mark: [0] });
  });

  it('schreibt verständliche Texte', () => {
    const todo = { title: 'Turnbeutel', note: null, dueDate: '2026-12-20', dueTime: '14:00' };
    expect(todoReminderMessage(todo, due, due - 10 * min, 'Europe/Berlin').message).toBe('Fällig in 10 Minuten (14:00)');
    expect(todoReminderMessage(todo, due, due - 6 * 60 * min, 'Europe/Berlin').message).toBe('Fällig heute um 14:00');
    expect(todoReminderMessage(todo, due, due - 24 * 60 * min, 'Europe/Berlin').message).toBe('Fällig morgen um 14:00');
    expect(todoReminderMessage({ ...todo, dueTime: null, note: 'blauer Beutel' }, due, due - 24 * 60 * min, 'Europe/Berlin').message).toBe(
      'Fällig morgen\nblauer Beutel',
    );
  });

  it('erinnert die zugewiesene Person zur gewählten Zeit, einmal', async () => {
    const sent: Record<string, unknown>[] = [];
    t = await testApp({ now: new Date('2026-12-20T10:00:00Z'), notifyFetch: async (_u, init) => (sent.push(JSON.parse(String(init?.body))), new Response('{}')) });
    const { anna, lena, lenaId } = await withFamily(t);
    const lenaTopic = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: lena } })).json().topic;

    const created = await t.app.inject({
      method: 'POST',
      url: '/api/todos',
      headers: { cookie: anna },
      payload: { title: 'Turnbeutel packen', assigneeId: lenaId, dueDate: '2026-12-20', dueTime: '14:00', reminders: [60, 10, 999] },
    });
    expect(created.statusCode).toBe(400); // 999 gibt es nicht

    const ok = await t.app.inject({
      method: 'POST',
      url: '/api/todos',
      headers: { cookie: anna },
      payload: { title: 'Turnbeutel packen', assigneeId: lenaId, dueDate: '2026-12-20', dueTime: '14:00', reminders: [10, 60] },
    });
    expect(ok.statusCode).toBe(201);
    const todo = (await t.app.inject('/api/modules/todos')).json().data.open[0];
    expect(todo).toMatchObject({ dueTime: '14:00', reminders: [60, 10] });

    await t.notifyTick();
    expect(sent).toHaveLength(0);
    t.setNow(new Date('2026-12-20T12:00:00Z')); // 13:00
    await t.notifyTick();
    await t.notifyTick();
    expect(sent).toEqual([expect.objectContaining({ topic: lenaTopic, title: 'Turnbeutel packen', message: 'Fällig heute um 14:00' })]);
    t.setNow(new Date('2026-12-20T12:50:00Z')); // 13:50
    await t.notifyTick();
    expect(sent).toHaveLength(2);
    expect(sent[1].message).toBe('Fällig in 10 Minuten (14:00)');
  });

  it('ganztägig: nur „1 Tag vorher“ und „am Tag“, Uhrzeit-Erinnerungen fallen weg', async () => {
    t = await testApp();
    const { anna } = await withFamily(t);
    await t.app.inject({
      method: 'POST',
      url: '/api/todos',
      headers: { cookie: anna },
      payload: { title: 'Müll trennen', dueDate: '2026-12-22', reminders: [1440, 60, 0] },
    });
    const todo = (await t.app.inject('/api/modules/todos')).json().data.open[0];
    expect(todo).toMatchObject({ dueTime: null, reminders: [1440, 0] });
  });
});
