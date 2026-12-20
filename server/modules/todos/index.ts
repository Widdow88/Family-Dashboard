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
  /** Uhrzeit „HH:MM“ (optional, nur mit Datum) */
  dueTime: string | null;
  /** Erinnerungen: Minuten vor der Fälligkeit (ganztägig: vor 9 Uhr am Fälligkeitstag) */
  reminders: number[];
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

/** Wählbare Erinnerungen mit Uhrzeit: 1 Tag, 6 Stunden, 1 Stunde, 10 Minuten vorher */
export const TIMED_OFFSETS = [1440, 360, 60, 10];
/** Ganztägig: 1 Tag vorher und am Tag selbst, jeweils um ALL_DAY_TIME */
export const ALL_DAY_OFFSETS = [1440, 0];
export const ALL_DAY_TIME = '09:00';
const REMINDER_OFFSETS = [1440, 360, 60, 10, 0];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseReminders(raw: unknown): number[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? REMINDER_OFFSETS.filter((o) => list.includes(o)) : [];
  } catch {
    return [];
  }
}

export function buildTodos(rows: Record<string, unknown>[], today: string): TodosData {
  const todos: Todo[] = rows.map((row) => {
    const dueDate = (row.due_date as string | null) ?? null;
    return {
      id: Number(row.id),
      title: String(row.title),
      note: (row.note as string | null) ?? null,
      assignee: readPerson(row, 'assignee_id', 'assignee'),
      dueDate,
      dueTime: dueDate ? ((row.due_time as string | null) ?? null) : null,
      reminders: dueDate ? parseReminders(row.reminders) : [],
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
      if (a.dueDate && b.dueDate) {
        // Gleicher Tag: mit Uhrzeit nach Uhrzeit, ohne Uhrzeit danach
        return (
          a.dueDate.localeCompare(b.dueDate) ||
          (a.dueTime ?? '99').localeCompare(b.dueTime ?? '99') ||
          a.meta.createdAt.localeCompare(b.meta.createdAt)
        );
      }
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

        let dueTime = keep('dueTime', 'due_time');
        if (dueTime === undefined) {
          dueTime = body.dueTime === null || body.dueTime === '' || body.dueTime === undefined ? null : body.dueTime;
          if (dueTime !== null && (typeof dueTime !== 'string' || !TIME.test(dueTime))) {
            throw new ValidationError('Bitte eine gültige Uhrzeit angeben.');
          }
        }
        if (!dueDate) dueTime = null;

        let reminders: number[];
        if (body.reminders === undefined && existing) reminders = parseReminders(existing.reminders);
        else {
          if (body.reminders !== undefined && body.reminders !== null && !Array.isArray(body.reminders)) {
            throw new ValidationError('Ungültige Erinnerungen.');
          }
          const list = (body.reminders as unknown[] | null | undefined) ?? [];
          if (list.some((o) => !REMINDER_OFFSETS.includes(o as number))) throw new ValidationError('Ungültige Erinnerungen.');
          reminders = REMINDER_OFFSETS.filter((o) => list.includes(o));
        }
        // Nur die zur Art passenden Erinnerungen behalten (ganztägig: 1 Tag vorher / am Tag)
        const allowed = dueTime ? TIMED_OFFSETS : ALL_DAY_OFFSETS;
        reminders = dueDate ? reminders.filter((o) => allowed.includes(o)) : [];

        return {
          title: title as string,
          note: (note as string | null) ?? null,
          assignee_id: (assigneeId as number | null) ?? null,
          due_date: (dueDate as string | null) ?? null,
          due_time: (dueTime as string | null) ?? null,
          reminders: reminders.length ? JSON.stringify(reminders) : null,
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
