import { useState } from 'preact/hooks';
import { useModule } from '../lib/store.tsx';
import { useEditor } from '../lib/editor.ts';
import { formatDayMonth, inDays } from '../lib/format.ts';
import type { Birthday, BirthdaysData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Meta } from '../components/Meta.tsx';
import { DangerButton, ErrorText, Field, Group, Toggle } from '../components/Form.tsx';

const VISIBLE = 5;

export function BirthdaysTile() {
  const state = useModule<BirthdaysData>('birthdays');
  const editor = useEditor<Birthday>('birthdays');
  const [showAll, setShowAll] = useState(false);
  const all = state?.data?.birthdays ?? [];
  const items = showAll ? all : all.slice(0, VISIBLE);

  return (
    <Tile title="Geburtstage" icon="🎂" tint="var(--pink)" state={state} onAdd={editor.openNew} addLabel="Geburtstag hinzufügen">
      {all.length === 0 ? (
        <button type="button" class="empty" onClick={editor.openNew}>
          Noch keine Geburtstage. Tippe hier, um den ersten einzutragen.
        </button>
      ) : (
        <ul class="list">
          {items.map((b) => (
            <li>
              <button type="button" class={`list-row${b.daysUntil === 0 ? ' list-row-today' : ''}`} onClick={() => editor.openEdit(b)}>
                <span class="list-emoji">{b.daysUntil === 0 ? '🥳' : '🎁'}</span>
                <span class="list-main">
                  <span class="list-title">{b.name}</span>
                  <span class="list-sub">
                    {formatDayMonth(b.nextDate)}
                    {b.turns !== null && ` · wird ${b.turns}`}
                  </span>
                </span>
                <span class={`badge${b.daysUntil <= 7 ? ' badge-soon' : ''}`}>{b.daysUntil === 0 ? 'Heute!' : inDays(b.daysUntil)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {all.length > VISIBLE && (
        <button type="button" class="link-button small" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Weniger anzeigen' : `Alle anzeigen (${all.length})`}
        </button>
      )}
      {editor.editing && <BirthdaySheet editor={editor} />}
    </Tile>
  );
}

function BirthdaySheet({ editor }: { editor: ReturnType<typeof useEditor<Birthday>> }) {
  const item = editor.editing === 'new' ? null : editor.editing;
  const pad = (n: number) => String(n).padStart(2, '0');
  const [name, setName] = useState(item?.name ?? '');
  const [noYear, setNoYear] = useState(item ? item.year === null : false);
  // Ohne Jahr nutzt das Datumsfeld ein Platzhalter-Schaltjahr (2000), damit der 29.2. möglich ist.
  const [date, setDate] = useState(item ? `${item.year ?? 2000}-${pad(item.month)}-${pad(item.day)}` : '');
  const [note, setNote] = useState(item?.note ?? '');

  const save = () => editor.save({ name, note, date: noYear ? date.slice(5) : date });

  return (
    <Sheet
      title={item ? item.name : 'Neuer Geburtstag'}
      onClose={editor.close}
      action={{ label: 'Sichern', onClick: save, disabled: editor.busy || !name.trim() || !date }}
    >
      <Group>
        <Field label="Name" value={name} onInput={setName} placeholder="z. B. Oma Inge" maxLength={60} autoFocus={!item} />
        <Field label="Geburtstag" type="date" value={date} onInput={setDate} />
        <Toggle label="Geburtsjahr unbekannt" checked={noYear} onChange={setNoYear} />
      </Group>
      <Group footer={noYear ? 'Ohne Jahr wird kein Alter angezeigt.' : undefined}>
        <Field label="Notiz" value={note} onInput={setNote} placeholder="optional, z. B. Geschenkidee" maxLength={120} />
      </Group>
      <ErrorText message={editor.error} />
      {item && (
        <>
          <p class="group-footer center">
            <Meta meta={item.meta} />
          </p>
          <DangerButton label="Geburtstag löschen" onClick={() => editor.remove(`Geburtstag von ${item.name} wirklich löschen?`)} />
        </>
      )}
    </Sheet>
  );
}
