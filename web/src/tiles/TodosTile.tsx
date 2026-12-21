import { useState } from 'preact/hooks';
import { useModule, useStore } from '../lib/store.tsx';
import { useEditor } from '../lib/editor.ts';
import { api, ApiError } from '../lib/api.ts';
import { addDays, ago, dueLabel, nextSaturday, todayIso } from '../lib/format.ts';
import type { Todo, TodosData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Meta } from '../components/Meta.tsx';
import { DangerButton, ErrorText, Field, Group, PersonPicker, TextArea, Toggle } from '../components/Form.tsx';

/** Erinnerungen zur Auswahl – mit Uhrzeit bzw. ganztägig (dann jeweils um 9 Uhr) */
const TIMED_REMINDERS = [
  { offset: 1440, label: '1 Tag vorher' },
  { offset: 360, label: '6 Std. vorher' },
  { offset: 60, label: '1 Std. vorher' },
  { offset: 10, label: '10 Min. vorher' },
];
const ALL_DAY_REMINDERS = [
  { offset: 1440, label: '1 Tag vorher (9 Uhr)' },
  { offset: 0, label: 'Am Tag (9 Uhr)' },
];

/** Filter pro Gerät merken: Lenas iPad zeigt Lenas Aufgaben, das Wand-Tablet alle. */
const FILTER_KEY = 'todos.filter';

export function TodosTile() {
  const state = useModule<TodosData>('todos');
  const { auth, ensureLogin } = useStore();
  const editor = useEditor<Todo>('todos');
  const [filter, setFilterState] = useState<number | null>(() => Number(localStorage.getItem(FILTER_KEY)) || null);
  const [showDone, setShowDone] = useState(false);
  // Sofortige Rückmeldung beim Abhaken, bevor der Server bestätigt.
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const [toggleError, setToggleError] = useState<string | null>(null);

  const setFilter = (id: number | null) => {
    localStorage.setItem(FILTER_KEY, id ? String(id) : '');
    setFilterState(id);
  };
  const activeFilter = auth.users.some((u) => u.id === filter) ? filter : null;
  const matches = (t: Todo) => activeFilter === null || t.assignee?.id === activeFilter || t.assignee === null;

  const open = (state?.data?.open ?? []).filter(matches);
  const done = (state?.data?.done ?? []).filter(matches);

  const toggle = async (todo: Todo, done: boolean) => {
    if (!(await ensureLogin())) return;
    setToggleError(null);
    setPending((p) => ({ ...p, [todo.id]: done }));
    try {
      await api.post(`/api/todos/${todo.id}/done`, { done });
    } catch (err) {
      setToggleError(err instanceof ApiError ? err.message : 'Das hat nicht geklappt.');
    } finally {
      // Kurz stehen lassen, damit man das Häkchen sieht, bevor der Eintrag wandert.
      setTimeout(() => setPending(({ [todo.id]: _, ...rest }) => rest), 600);
    }
  };

  const title = open.length > 0 ? `To-Dos · ${open.length} offen` : 'To-Dos';

  return (
    <Tile title={title} icon="✅" tint="var(--blue)" state={state} onAdd={editor.openNew} addLabel="To-Do hinzufügen">
      {auth.users.length > 1 && (
        <PersonPicker people={auth.users} value={activeFilter} onChange={setFilter} noneLabel="Alle" />
      )}

      {open.length === 0 ? (
        <button type="button" class="empty" onClick={editor.openNew}>
          {done.length > 0 ? 'Alles erledigt 🎉' : 'Keine offenen To-Dos. Tippe hier, um eins anzulegen.'}
        </button>
      ) : (
        <ul class="list">
          {open.map((t) => (
            <TodoRow todo={t} checked={pending[t.id] ?? false} onToggle={() => toggle(t, !(pending[t.id] ?? false))} onOpen={() => editor.openEdit(t)} />
          ))}
        </ul>
      )}
      <ErrorText message={toggleError} />

      {done.length > 0 && (
        <button type="button" class="link-button small" onClick={() => setShowDone(!showDone)}>
          {showDone ? 'Erledigte ausblenden' : `Erledigte anzeigen (${done.length})`}
        </button>
      )}
      {showDone && (
        <ul class="list list-done">
          {done.map((t) => (
            <TodoRow todo={t} checked={pending[t.id] ?? true} onToggle={() => toggle(t, !(pending[t.id] ?? true))} onOpen={() => editor.openEdit(t)} />
          ))}
        </ul>
      )}

      {editor.editing && <TodoSheet editor={editor} defaultAssignee={activeFilter} />}
    </Tile>
  );
}

function TodoRow({ todo, checked, onToggle, onOpen }: { todo: Todo; checked: boolean; onToggle: () => void; onOpen: () => void }) {
  const overdue = !todo.doneAt && todo.dueInDays !== null && todo.dueInDays < 0;
  const dueToday = !todo.doneAt && todo.dueInDays === 0;
  return (
    <li class={`todo${checked ? ' todo-checked' : ''}`}>
      <button
        type="button"
        class="check"
        role="checkbox"
        aria-checked={checked}
        aria-label={checked ? `„${todo.title}“ wieder öffnen` : `„${todo.title}“ erledigt`}
        onClick={onToggle}
      >
        <span class="check-circle" style={todo.assignee ? { borderColor: checked ? undefined : todo.assignee.color } : undefined} />
      </button>
      <button type="button" class="todo-main" onClick={onOpen}>
        <span class="list-title todo-title">{todo.title}</span>
        <span class="list-sub todo-sub">
          {todo.doneAt && todo.doneBy ? (
            <span>
              erledigt von {todo.doneBy.name} · {ago(todo.doneAt)}
            </span>
          ) : (
            <>
              {todo.dueDate && todo.dueInDays !== null && (
                <span class={overdue ? 'due-overdue' : dueToday ? 'due-today' : ''}>
                  {dueLabel(todo.dueDate, todo.dueInDays)}
                  {todo.dueTime && ` · ${todo.dueTime}`}
                  {todo.reminders.length > 0 && <span aria-label="mit Erinnerung"> 🔔</span>}
                </span>
              )}
              {todo.assignee && (
                <span class="todo-person">
                  <span class="meta-dot" style={{ background: todo.assignee.color }} />
                  {todo.assignee.name}
                </span>
              )}
              {todo.note && <span class="todo-note">{todo.note}</span>}
            </>
          )}
        </span>
      </button>
    </li>
  );
}

function TodoSheet({ editor, defaultAssignee }: { editor: ReturnType<typeof useEditor<Todo>>; defaultAssignee: number | null }) {
  const { auth } = useStore();
  const item = editor.editing === 'new' ? null : editor.editing;
  const today = todayIso();
  const [title, setTitle] = useState(item?.title ?? '');
  const [note, setNote] = useState(item?.note ?? '');
  const [assigneeId, setAssigneeId] = useState<number | null>(item ? item.assignee?.id ?? null : defaultAssignee);
  const [hasDue, setHasDue] = useState(Boolean(item?.dueDate));
  const [dueDate, setDueDate] = useState(item?.dueDate ?? today);
  const [hasTime, setHasTime] = useState(Boolean(item?.dueTime));
  const [dueTime, setDueTime] = useState(item?.dueTime ?? defaultTime(item?.dueDate ?? today, today));
  const [reminders, setReminders] = useState<number[]>(item?.reminders ?? []);
  const options = hasTime ? TIMED_REMINDERS : ALL_DAY_REMINDERS;
  // Wer die Erinnerung bekommt: die zugewiesene Person, bei „Alle“ wer das To-Do angelegt hat
  const creator = item?.meta.createdBy ?? null;
  const recipientText =
    assigneeId !== null
      ? `Die Erinnerung bekommt ${auth.users.find((u) => u.id === assigneeId)?.name ?? 'die zugewiesene Person'}`
      : creator && creator.id !== auth.user?.id
        ? `Die Erinnerung bekommt ${creator.name}`
        : 'Die Erinnerung bekommst du';

  const switchTime = (on: boolean) => {
    setHasTime(on);
    // Nur Erinnerungen behalten, die es in der neuen Art auch gibt (1 Tag vorher)
    const allowed = (on ? TIMED_REMINDERS : ALL_DAY_REMINDERS).map((o) => o.offset);
    setReminders((r) => r.filter((o) => allowed.includes(o)));
  };
  const toggleReminder = (offset: number) =>
    setReminders((r) => (r.includes(offset) ? r.filter((o) => o !== offset) : [...r, offset]));

  const quick = [
    { label: 'Heute', date: today },
    { label: 'Morgen', date: addDays(today, 1) },
    { label: 'Wochenende', date: nextSaturday(addDays(today, 1)) },
    { label: 'In 1 Woche', date: addDays(today, 7) },
  ];

  const save = () =>
    editor.save({
      title,
      note,
      assigneeId,
      dueDate: hasDue ? dueDate : null,
      dueTime: hasDue && hasTime ? dueTime : null,
      reminders: hasDue ? reminders.filter((o) => options.some((x) => x.offset === o)) : [],
    });

  return (
    <Sheet
      title={item ? 'To-Do' : 'Neues To-Do'}
      onClose={editor.close}
      action={{ label: 'Sichern', onClick: save, disabled: editor.busy || !title.trim() || (hasDue && (!dueDate || (hasTime && !dueTime))) }}
    >
      <Group>
        <Field label="Titel" value={title} onInput={setTitle} placeholder="z. B. Turnbeutel packen" maxLength={120} autoFocus={!item} />
        <TextArea value={note} onInput={setNote} placeholder="Notiz (optional)" maxLength={300} rows={2} />
      </Group>

      <p class="group-title">Für wen?</p>
      <PersonPicker people={auth.users} value={assigneeId} onChange={setAssigneeId} noneLabel="Alle" />

      <Group>
        <Toggle label="Fällig am" checked={hasDue} onChange={setHasDue} />
        {hasDue && <Field label="Datum" type="date" value={dueDate} onInput={setDueDate} />}
      </Group>
      {hasDue && (
        <div class="chips quick-dates">
          {quick.map((q) => (
            <button type="button" class={`chip${q.date === dueDate ? ' active' : ''}`} onClick={() => setDueDate(q.date)}>
              {q.label}
            </button>
          ))}
        </div>
      )}
      {hasDue && (
        <>
          <Group footer={hasTime ? undefined : 'Ohne Uhrzeit gilt das To-Do für den ganzen Tag.'}>
            <Toggle label="Uhrzeit" checked={hasTime} onChange={switchTime} />
            {hasTime && <Field label="Um" type="time" value={dueTime} onInput={setDueTime} />}
          </Group>
          <p class="group-title">Erinnerung aufs Handy</p>
          <div class="chips chips-wrap">
            {options.map((o) => (
              <button
                type="button"
                class={`chip${reminders.includes(o.offset) ? ' active' : ''}`}
                aria-pressed={reminders.includes(o.offset)}
                onClick={() => toggleReminder(o.offset)}
              >
                🔔 {o.label}
              </button>
            ))}
          </div>
          <p class="group-footer reminder-hint">
            {reminders.length > 0
              ? `${recipientText} über die ntfy-App (einrichten im Benutzermenü unter „Benachrichtigungen“).`
              : 'Mehrere Erinnerungen möglich.'}
          </p>
        </>
      )}

      <ErrorText message={editor.error} />
      {item && (
        <>
          <p class="group-footer center">
            <Meta meta={item.meta} />
          </p>
          <DangerButton label="To-Do löschen" onClick={() => editor.remove(`„${item.title}“ wirklich löschen?`)} />
        </>
      )}
    </Sheet>
  );
}

/** Vorschlag für die Uhrzeit: heute die nächste volle Stunde, sonst 9 Uhr */
function defaultTime(date: string, today: string): string {
  if (date !== today) return '09:00';
  const next = Math.min(new Date().getHours() + 1, 23);
  return `${String(next).padStart(2, '0')}:00`;
}
