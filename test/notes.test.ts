import { afterEach, describe, expect, it } from 'vitest';
import { testApp, withFamily } from './helpers.ts';

type TestApp = Awaited<ReturnType<typeof testApp>>;
let t: TestApp;
afterEach(async () => t?.close());

describe('Pinnwand', () => {
  it('zeigt Notizen mit Autor, neueste zuerst', async () => {
    t = await testApp();
    const { anna, lena } = await withFamily(t);
    await t.app.inject({ method: 'POST', url: '/api/notes', headers: { cookie: anna }, payload: { text: 'Bin heute später da', color: 'blue' } });
    t.setNow(new Date('2026-12-20T11:00:00Z'));
    await t.app.inject({ method: 'POST', url: '/api/notes', headers: { cookie: lena }, payload: { text: 'Hab dich lieb, Mama!' } });

    const notes = (await t.app.inject('/api/modules/notes')).json().data.notes;
    expect(notes.map((n: { text: string; color: string; meta: { createdBy: { name: string } } }) => [n.text, n.color, n.meta.createdBy.name])).toEqual([
      ['Hab dich lieb, Mama!', 'yellow', 'Lena'],
      ['Bin heute später da', 'blue', 'Anna'],
    ]);
  });

  it('blendet abgelaufene Notizen ab dem Folgetag aus', async () => {
    t = await testApp();
    const { anna } = await withFamily(t);
    await t.app.inject({ method: 'POST', url: '/api/notes', headers: { cookie: anna }, payload: { text: 'Nur heute', expiresOn: '2026-12-20' } });
    await t.app.inject({ method: 'POST', url: '/api/notes', headers: { cookie: anna }, payload: { text: 'Für immer' } });
    expect((await t.app.inject('/api/modules/notes')).json().data.notes).toHaveLength(2);

    t.setNow(new Date('2026-12-21T08:00:00Z'));
    await t.registry.refresh('notes');
    const notes = (await t.app.inject('/api/modules/notes')).json().data.notes;
    expect(notes.map((n: { text: string }) => n.text)).toEqual(['Für immer']);
  });

  it('prüft Text und Farbe und kürzt lange Texte im Verlauf', async () => {
    t = await testApp();
    const { anna } = await withFamily(t);
    expect((await t.app.inject({ method: 'POST', url: '/api/notes', headers: { cookie: anna }, payload: { text: '  ' } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'POST', url: '/api/notes', headers: { cookie: anna }, payload: { text: 'Hi', color: 'rot' } })).json().error).toBe('Ungültige Farbe.');

    const long = 'Bitte denkt daran, morgen früh die Turnbeutel einzupacken, sonst gibt es Ärger';
    await t.app.inject({ method: 'POST', url: '/api/notes', headers: { cookie: anna }, payload: { text: long } });
    const [entry] = (await t.app.inject({ url: '/api/audit?module=notes', headers: { cookie: anna } })).json();
    expect(entry.summary).toBe('Anna hat die Notiz „Bitte denkt daran, morgen früh die Turnb …“ angelegt');
  });
});
