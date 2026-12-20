import type { DashboardModule } from '../../core/module.ts';
import { daysBetween, isValidIsoDate, todayIn } from '../../core/dates.ts';
import { notFound, parseId, requireUser } from '../../core/http.ts';
import { transaction } from '../../db/database.ts';
import {
  ValidationError,
  readMeta,
  readPerson,
  registerCrud,
  selectWithAuthors,
  textField,
  type PersonRef,
  type RecordMeta,
} from '../../core/records.ts';

export interface Todo {
  id: number;
  title: string;
  note: string | null;
  assignee: PersonRef | null;
  dueDate: string | null;
  /** Tage bis zur Fälligkeit (negativ = überfällig), null ohne Fälligkeit. */
  dueInDays: number | null;
  doneAt: string | null;
  doneBy: PersonRef | null;
  meta: RecordMeta;
}

export interface TodosData {
  today: string;
  open: Todo[];
  /** Erledigt in den letzten Tagen (zum Rückgängigmachen und als kleines Erfolgserlebnis). */
  done: Todo[];
}

/** Erledigte To-Dos bleiben so lange in der Kachel sichtbar. */
export const DONE_VISIBLE_DAYS = 7;

const PEOPLE = { assignee: 'assignee_id', done_by: 'done_by' };

export function buildTodos(rows: Record<string, unknown>[], today: string): TodosData {
  const todos: Todo[] = rows.map((row) => {
    const dueDate = (row.due_date as string | null) ?? null;
    return {
      id: Number(row.id),
      title: String(row.title),
      note: (row.note as string | null) ?? null,
      assignee: readPerson(row, 'assignee_id', 'assignee'),
      dueDate,
      dueInDays: dueDate ? daysBetween(today, dueDate) : null,
      doneAt: (row.done_at as string | null) ?? null,
      doneBy: readPerson(row, 'done_by', 'done_by'),
      meta: readMeta(row),
    };
  });

  // Offen: Fällige zuerst (überfällig ganz oben), dann ohne Datum in Anlage-Reihenfolge.
  const open = todos
    .filter((t) => !t.doneAt)
    .sort((a, b) => {
      if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate) || a.meta.createdAt.localeCompare(b.meta.createdAt);
      if (a.dueDate) return -1;
      if (b.dueDate) return 1;
      return a.meta.createdAt.localeCompare(b.meta.createdAt);
    });
  const done = todos.filter((t) => t.doneAt).sort((a, b) => b.doneAt!.localeCompare(a.doneAt!));
  return { today, open, done };
}

export const todosModule: DashboardModule<TodosData> = {
  id: 'todos',
  title: 'To-Dos',
  intervalMs: 5 * 60_000,
  staleAfterMs: Number.POSITIVE_INFINITY,
  load: (ctx) => {
    const now = ctx.now();
    const since = new Date(now.getTime() - DONE_VISIBLE_DAYS * 86_400_000).toISOString();
    const rows = ctx.db
      .prepare(selectWithAuthors('todos', 'WHERE t.done_at IS NULL OR t.done_at >= ?', PEOPLE))
      .all(since) as Record<string, unknown>[];
    return buildTodos(rows, todayIn(ctx.config.timeZone, now));
  },
  routes: (app, ctx) => {
    const { db, audit } = ctx;

    registerCrud(app, ctx, {
      module: 'todos',
      table: 'todos',
      noun: 'das To-Do',
      describe: (row) => String(row.title),
      validate: (body, existing) => {
        const keep = (key: string, column: string) => body[key] === undefined && existing !== null ? existing[column] : undefined;

        const title = keep('title', 'title') ?? textField(body.title, 'Titel', { max: 120 });
        const note = body.note === undefined && existing ? existing.note : textField(body.note, 'Notiz', { max: 300, required: false });

        let assigneeId = keep('assigneeId', 'assignee_id');
        if (assigneeId === undefined) {
          assigneeId = body.assigneeId === null || body.assigneeId === '' || body.assigneeId === undefined ? null : Number(body.assigneeId);
          if (assigneeId !== null && !db.prepare('SELECT id FROM users WHERE id = ?').get(assigneeId as number)) {
            throw new ValidationError('Diese Person gibt es nicht.');
          }
        }

        let dueDate = keep('dueDate', 'due_date');
        if (dueDate === undefined) {
          dueDate = body.dueDate === null || body.dueDate === '' || body.dueDate === undefined ? null : body.dueDate;
          if (dueDate !== null && (typeof dueDate !== 'string' || !isValidIsoDate(dueDate))) {
            throw new ValidationError('Bitte ein gültiges Fälligkeitsdatum angeben.');
          }
        }

        return {
          title: title as string,
          note: (note as string | null) ?? null,
          assignee_id: (assigneeId as number | null) ?? null,
          due_date: (dueDate as string | null) ?? null,
        };
      },
    });

    // Abhaken / wieder öffnen – mit eigenem, gut lesbarem Verlaufseintrag.
    app.post('/api/todos/:id/done', async (req) => {
      const actor = requireUser(req);
      const id = parseId((req.params as { id: string }).id);
      const done = (req.body as { done?: unknown } | undefined)?.done !== false;
      const existing = db.prepare('SELECT * FROM todos WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      if (!existing) throw notFound('To-Do');
      if (Boolean(existing.done_at) === done) return { id, done };

      const at = ctx.now().toISOString();
      transaction(db, () => {
        db.prepare('UPDATE todos SET done_at = ?, done_by = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
          done ? at : null,
          done ? actor.id : null,
          at,
          actor.id,
          id,
        );
        audit.record({
          actor,
          module: 'todos',
          action: 'update',
          entityId: id,
          summary: done
            ? `${actor.name} hat „${String(existing.title)}“ erledigt`
            : `${actor.name} hat „${String(existing.title)}“ wieder geöffnet`,
          before: { done: Boolean(existing.done_at) },
          after: { done },
        });
      });
      await ctx.refresh();
      return { id, done };
    });
  },
};
