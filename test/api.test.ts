import { afterEach, describe, expect, it } from 'vitest';
import { cookieFrom, testApp } from './helpers.ts';

type TestApp = Awaited<ReturnType<typeof testApp>>;
let t: TestApp;
afterEach(async () => t?.close());

async function setupAdmin() {
  const res = await t.app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Anna', pin: '1234' } });
  expect(res.statusCode).toBe(201);
  return cookieFrom(res);
}

async function login(userId: number, pin: string) {
  return t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { userId, pin } });
}

describe('Benutzer & Anmeldung', () => {
  it('verlangt bei leerer Datenbank die Ersteinrichtung, danach nicht mehr', async () => {
    t = await testApp();
    let state = (await t.app.inject('/api/auth/state')).json();
    expect(state).toMatchObject({ needsSetup: true, user: null, users: [] });

    const cookie = await setupAdmin();
    state = (await t.app.inject({ url: '/api/auth/state', headers: { cookie } })).json();
    expect(state.needsSetup).toBe(false);
    expect(state.user).toMatchObject({ name: 'Anna', role: 'admin' });

    const again = await t.app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Max', pin: '9999' } });
    expect(again.statusCode).toBe(409);
  });

  it('gibt nie PIN-Hashes heraus', async () => {
    t = await testApp();
    const cookie = await setupAdmin();
    const bodies = [
      (await t.app.inject('/api/auth/state')).body,
      (await t.app.inject('/api/users')).body,
      (await t.app.inject({ url: '/api/audit', headers: { cookie } })).body,
    ];
    for (const body of bodies) expect(body).not.toMatch(/pin_hash|scrypt\$/);
  });

  it('prüft die PIN und sperrt nach zu vielen Fehlversuchen', async () => {
    t = await testApp();
    await setupAdmin();
    expect((await login(1, '0000')).statusCode).toBe(401);
    expect((await login(1, '1234')).statusCode).toBe(200);

    for (let i = 0; i < 4; i++) expect((await login(1, '0000')).statusCode).toBe(401);
    expect((await login(1, '0000')).statusCode).toBe(429);
    // Auch die richtige PIN hilft während der Sperre nicht.
    expect((await login(1, '1234')).statusCode).toBe(429);

    t.setNow(new Date(Date.parse('2026-12-20T10:00:00Z') + 6 * 60_000));
    expect((await login(1, '1234')).statusCode).toBe(200);
  });

  it('lässt nur Admins Benutzer verwalten', async () => {
    t = await testApp();
    const admin = await setupAdmin();
    const created = await t.app.inject({
      method: 'POST', url: '/api/users', headers: { cookie: admin },
      payload: { name: 'Lena', pin: '4321', role: 'member' },
    });
    expect(created.statusCode).toBe(201);
    const lena = created.json();

    const member = cookieFrom(await login(lena.id, '4321'));
    const forbidden = await t.app.inject({ method: 'POST', url: '/api/users', headers: { cookie: member }, payload: { name: 'X', pin: '1111' } });
    expect(forbidden.statusCode).toBe(403);

    // Eigene Farbe darf jeder ändern, die Rolle nicht.
    const ownColor = await t.app.inject({ method: 'PATCH', url: `/api/users/${lena.id}`, headers: { cookie: member }, payload: { color: '#123456' } });
    expect(ownColor.json().color).toBe('#123456');
    const ownRole = await t.app.inject({ method: 'PATCH', url: `/api/users/${lena.id}`, headers: { cookie: member }, payload: { role: 'admin' } });
    expect(ownRole.statusCode).toBe(403);

    // Der letzte Admin kann nicht herabgestuft werden.
    const demote = await t.app.inject({ method: 'PATCH', url: '/api/users/1', headers: { cookie: admin }, payload: { role: 'member' } });
    expect(demote.statusCode).toBe(400);
  });

  it('beendet Sitzungen nach dem Abmelden', async () => {
    t = await testApp();
    const cookie = await setupAdmin();
    await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    const state = (await t.app.inject({ url: '/api/auth/state', headers: { cookie } })).json();
    expect(state.user).toBeNull();
  });
});

describe('Bearbeiten mit Autor und Verlauf', () => {
  it('erlaubt Ansehen ohne, Ändern nur mit Anmeldung', async () => {
    t = await testApp();
    expect((await t.app.inject('/api/modules/countdowns')).statusCode).toBe(200);
    const res = await t.app.inject({ method: 'POST', url: '/api/countdowns', payload: { title: 'Urlaub', date: '2027-07-20' } });
    expect(res.statusCode).toBe(401);
  });

  it('merkt sich, wer anlegt und ändert, und schreibt den Verlauf', async () => {
    t = await testApp();
    const anna = await setupAdmin();
    const lena = (await t.app.inject({ method: 'POST', url: '/api/users', headers: { cookie: anna }, payload: { name: 'Lena', pin: '4321' } })).json();
    const lenaCookie = cookieFrom(await login(lena.id, '4321'));

    const created = await t.app.inject({ method: 'POST', url: '/api/countdowns', headers: { cookie: anna }, payload: { title: 'Urlaub', date: '2027-07-20', emoji: '🏖️' } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    await t.app.inject({ method: 'PATCH', url: `/api/countdowns/${id}`, headers: { cookie: lenaCookie }, payload: { title: 'Sommerurlaub' } });

    const state = (await t.app.inject('/api/modules/countdowns')).json();
    const countdown = state.data.upcoming[0];
    expect(countdown).toMatchObject({ title: 'Sommerurlaub', emoji: '🏖️', daysLeft: 212 });
    expect(countdown.meta.createdBy.name).toBe('Anna');
    expect(countdown.meta.updatedBy.name).toBe('Lena');

    const audit = (await t.app.inject({ url: '/api/audit?module=countdowns', headers: { cookie: anna } })).json();
    expect(audit.map((e: { summary: string }) => e.summary)).toEqual([
      'Lena hat den Countdown „Sommerurlaub“ geändert',
      'Anna hat den Countdown „Urlaub“ angelegt',
    ]);
    expect(audit[0].before.title).toBe('Urlaub');
    expect(audit[0].after.title).toBe('Sommerurlaub');
  });

  it('prüft Eingaben und meldet Fehler auf Deutsch', async () => {
    t = await testApp();
    const cookie = await setupAdmin();
    const bad = await t.app.inject({ method: 'POST', url: '/api/countdowns', headers: { cookie }, payload: { title: 'X', date: '2027-02-30' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('Bitte ein gültiges Datum angeben.');

    const birthday = await t.app.inject({ method: 'POST', url: '/api/birthdays', headers: { cookie }, payload: { name: 'Oma', date: '03-01' } });
    expect(birthday.statusCode).toBe(201);
    const data = (await t.app.inject('/api/modules/birthdays')).json().data;
    expect(data.birthdays[0]).toMatchObject({ name: 'Oma', month: 3, day: 1, year: null, turns: null });
  });

  it('löscht Einträge und protokolliert den alten Stand', async () => {
    t = await testApp();
    const cookie = await setupAdmin();
    const { id } = (await t.app.inject({ method: 'POST', url: '/api/birthdays', headers: { cookie }, payload: { name: 'Opa', date: '1948-05-02' } })).json();
    const del = await t.app.inject({ method: 'DELETE', url: `/api/birthdays/${id}`, headers: { cookie } });
    expect(del.statusCode).toBe(204);
    const [entry] = (await t.app.inject({ url: '/api/audit?module=birthdays', headers: { cookie } })).json();
    expect(entry).toMatchObject({ action: 'delete', summary: 'Anna hat den Geburtstag von „Opa“ gelöscht' });
    expect(entry.before).toMatchObject({ name: 'Opa', year: 1948 });
  });
});

describe('Angemeldet bleiben', () => {
  const day = 86_400_000;
  const start = new Date('2026-12-20T10:00:00Z');
  const state = (cookie: string) => t.app.inject({ method: 'GET', url: '/api/auth/state', headers: { cookie } });

  it('verlängert die Sitzung bei Nutzung, sodass aktive Geräte angemeldet bleiben', async () => {
    t = await testApp({ now: start });
    const cookie = await setupAdmin();
    // Alle 60 Tage benutzt → nach 180 Tagen immer noch angemeldet (ohne Verlängerung wäre nach 90 Schluss)
    for (const d of [60, 120, 180]) {
      t.setNow(new Date(start.getTime() + d * day));
      const res = await state(cookie);
      expect(res.json().user?.name).toBe('Anna');
    }
  });

  it('meldet nach 90 Tagen ohne Nutzung ab', async () => {
    t = await testApp({ now: start });
    const cookie = await setupAdmin();
    t.setNow(new Date(start.getTime() + 91 * day));
    expect((await state(cookie)).json().user).toBeNull();
  });

  it('schreibt höchstens einmal am Tag', async () => {
    t = await testApp({ now: start });
    const cookie = await setupAdmin();
    const res = await state(cookie);
    expect(res.headers['set-cookie']).toBeUndefined();
    t.setNow(new Date(start.getTime() + 2 * day));
    expect(String((await state(cookie)).headers['set-cookie'])).toContain('Max-Age=');
  });
});

describe('Eigene Ansicht pro Benutzer', () => {
  const state = (cookie?: string) => t.app.inject({ method: 'GET', url: '/api/auth/state', headers: cookie ? { cookie } : {} });
  const put = (cookie: string | undefined, payload: unknown) =>
    t.app.inject({ method: 'PUT', url: '/api/me/layout', headers: cookie ? { cookie } : {}, payload: payload as object });

  it('speichert Reihenfolge und ausgeblendete Kacheln beim Benutzer', async () => {
    t = await testApp();
    const cookie = await setupAdmin();
    expect((await state(cookie)).json().layout).toBeNull();
    const res = await put(cookie, { order: ['todos', 'quote', 'todos'], hidden: ['quote'] });
    expect(res.statusCode).toBe(200);
    expect((await state(cookie)).json().layout).toEqual({ order: ['todos', 'quote'], hidden: ['quote'] });
    // Ohne Anmeldung: Standardansicht
    expect((await state()).json().layout).toBeNull();
    await put(cookie, { reset: true });
    expect((await state(cookie)).json().layout).toBeNull();
  });

  it('speichert auch die Ansicht von „Zuhause“', async () => {
    t = await testApp();
    const cookie = await setupAdmin();
    const home = { order: ['appliances', 'area:Lampen', 'device:3'], hidden: ['area:3D-Drucker'] };
    expect((await put(cookie, { order: [], hidden: [], home })).statusCode).toBe(200);
    expect((await state(cookie)).json().layout).toEqual({ order: [], hidden: [], home });
    expect((await put(cookie, { order: [], hidden: [], home: { order: ['x'.repeat(81)], hidden: [] } })).statusCode).toBe(400);
  });

  it('nur angemeldet und nur gültige Kachel-Namen', async () => {
    t = await testApp();
    const cookie = await setupAdmin();
    expect((await put(undefined, { order: [], hidden: [] })).statusCode).toBe(401);
    expect((await put(cookie, { order: ['<script>'], hidden: [] })).statusCode).toBe(400);
    expect((await put(cookie, { order: 'todos', hidden: [] })).statusCode).toBe(400);
  });
});
