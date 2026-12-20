import { afterEach, describe, expect, it } from 'vitest';
import { buildTodos } from '../server/modules/todos/index.ts';
import { testApp, withFamily } from './helpers.ts';

type TestApp = Awaited<ReturnType<typeof testApp>>;
let t: TestApp;
afterEach(async () => t?.close());

const row = (id: number, title: string, due: string | null, created: string, doneAt: string | null = null) => ({
  id, title, note: null, assignee_id: null, due_date: due, done_at: doneAt, done_by: null,
  created_at: created, created_by: null, updated_at: created, updated_by: null,
});

describe('To-Dos: Sortierung', () => {
  it('zeigt Überfälliges und Fälliges zuerst, dann den Rest in Anlage-Reihenfolge', () => {
    const data = buildTodos(
      [
        row(1, 'Ohne Datum alt', null, '2026-12-01T10:00:00Z'),
        row(2, 'Nächste Woche', '2026-12-27', '2026-12-02T10:00:00Z'),
        row(3, 'Überfällig', '2026-12-18', '2026-12-03T10:00:00Z'),
        row(4, 'Ohne Datum neu', null, '2026-12-04T10:00:00Z'),
        row(5, 'Erledigt', null, '2026-12-05T10:00:00Z', '2026-12-19T10:00:00Z'),
      ],
      '2026-12-20',
    );
    expect(data.open.map((x) => [x.title, x.dueInDays])).toEqual([
      ['Überfällig', -2],
      ['Nächste Woche', 7],
      ['Ohne Datum alt', null],
      ['Ohne Datum neu', null],
    ]);
    expect(data.done.map((x) => x.title)).toEqual(['Erledigt']);
  });
});

describe('To-Dos: API', () => {
  it('legt an, weist zu, hakt ab und protokolliert, wer es war', async () => {
    t = await testApp();
    const { anna, lena, lenaId } = await withFamily(t);

    const created = await t.app.inject({
      method: 'POST', url: '/api/todos', headers: { cookie: anna },
      payload: { title: 'Zimmer aufräumen', assigneeId: lenaId, dueDate: '2026-12-21' },
    });
    expect(created.statusCode).toBe(201);
    const { id } = created.json();

    let data = (await t.app.inject('/api/modules/todos')).json().data;
    expect(data.open[0]).toMatchObject({ title: 'Zimmer aufräumen', dueInDays: 1, assignee: { name: 'Lena' }, doneBy: null });

    const done = await t.app.inject({ method: 'POST', url: `/api/todos/${id}/done`, headers: { cookie: lena }, payload: { done: true } });
    expect(done.statusCode).toBe(200);
    data = (await t.app.inject('/api/modules/todos')).json().data;
    expect(data.open).toHaveLength(0);
    expect(data.done[0]).toMatchObject({ title: 'Zimmer aufräumen', doneBy: { name: 'Lena' } });

    await t.app.inject({ method: 'POST', url: `/api/todos/${id}/done`, headers: { cookie: anna }, payload: { done: false } });
    data = (await t.app.inject('/api/modules/todos')).json().data;
    expect(data.open[0].doneBy).toBeNull();

    const audit = (await t.app.inject({ url: '/api/audit?module=todos', headers: { cookie: anna } })).json();
    expect(audit.map((e: { summary: string }) => e.summary)).toEqual([
      'Anna hat „Zimmer aufräumen“ wieder geöffnet',
      'Lena hat „Zimmer aufräumen“ erledigt',
      'Anna hat das To-Do „Zimmer aufräumen“ angelegt',
    ]);
  });

  it('blendet Erledigtes nach einer Woche aus der Kachel aus', async () => {
    t = await testApp();
    const { anna } = await withFamily(t);
    const { id } = (await t.app.inject({ method: 'POST', url: '/api/todos', headers: { cookie: anna }, payload: { title: 'Müll' } })).json();
    await t.app.inject({ method: 'POST', url: `/api/todos/${id}/done`, headers: { cookie: anna }, payload: {} });
    expect((await t.app.inject('/api/modules/todos')).json().data.done).toHaveLength(1);

    t.setNow(new Date('2026-12-28T10:00:00Z'));
    await t.registry.refresh('todos');
    expect((await t.app.inject('/api/modules/todos')).json().data.done).toHaveLength(0);
  });

  it('behält beim Ändern nicht genannte Felder und prüft Eingaben', async () => {
    t = await testApp();
    const { anna, lenaId } = await withFamily(t);
    const { id } = (await t.app.inject({
      method: 'POST', url: '/api/todos', headers: { cookie: anna },
      payload: { title: 'Geschenk kaufen', assigneeId: lenaId, dueDate: '2026-12-22' },
    })).json();

    await t.app.inject({ method: 'PATCH', url: `/api/todos/${id}`, headers: { cookie: anna }, payload: { title: 'Geschenk für Oma kaufen' } });
    const todo = (await t.app.inject('/api/modules/todos')).json().data.open[0];
    expect(todo).toMatchObject({ title: 'Geschenk für Oma kaufen', dueDate: '2026-12-22', assignee: { id: lenaId } });

    // Zuweisung und Datum entfernen
    await t.app.inject({ method: 'PATCH', url: `/api/todos/${id}`, headers: { cookie: anna }, payload: { assigneeId: null, dueDate: null } });
    expect((await t.app.inject('/api/modules/todos')).json().data.open[0]).toMatchObject({ assignee: null, dueDate: null });

    const bad = await t.app.inject({ method: 'POST', url: '/api/todos', headers: { cookie: anna }, payload: { title: 'X', assigneeId: 999 } });
    expect(bad.json().error).toBe('Diese Person gibt es nicht.');
    const noAuth = await t.app.inject({ method: 'POST', url: `/api/todos/${id}/done`, payload: {} });
    expect(noAuth.statusCode).toBe(401);
  });
});
