import { useState } from 'preact/hooks';
import { useModule } from '../lib/store.tsx';
import { useEditor } from '../lib/editor.ts';
import { addDays, ago, formatDayMonth, todayIso } from '../lib/format.ts';
import type { Note, NoteColor, NotesData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Avatar } from '../components/Avatar.tsx';
import { Meta } from '../components/Meta.tsx';
import { DangerButton, ErrorText, Segmented } from '../components/Form.tsx';

const COLORS: { value: NoteColor; label: string }[] = [
  { value: 'yellow', label: 'Gelb' },
  { value: 'green', label: 'Grün' },
  { value: 'blue', label: 'Blau' },
  { value: 'pink', label: 'Rosa' },
  { value: 'purple', label: 'Lila' },
];

type Expiry = 'keep' | 'today' | 'week' | 'month' | 'none';

export function NotesTile() {
  const state = useModule<NotesData>('notes');
  const editor = useEditor<Note>('notes');
  const notes = state?.data?.notes ?? [];

  return (
    <Tile title="Pinnwand" icon="📌" tint="var(--red)" state={state} onAdd={editor.openNew} addLabel="Notiz anpinnen">
      {notes.length === 0 ? (
        <button type="button" class="empty" onClick={editor.openNew}>
          Noch nichts angepinnt. Tippe hier für eine Nachricht an die Familie.
        </button>
      ) : (
        <div class="notes">
          {notes.map((n) => (
            <button type="button" class={`note note-${n.color}`} onClick={() => editor.openEdit(n)}>
              <span class="note-text">{n.text}</span>
              {n.meta.createdBy && (
                <span class="note-foot">
                  <Avatar person={n.meta.createdBy} size={20} />
                  {n.meta.createdBy.name} · {ago(n.meta.createdAt)}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {editor.editing && <NoteSheet editor={editor} />}
    </Tile>
  );
}

function NoteSheet({ editor }: { editor: ReturnType<typeof useEditor<Note>> }) {
  const item = editor.editing === 'new' ? null : editor.editing;
  const [text, setText] = useState(item?.text ?? '');
  const [color, setColor] = useState<NoteColor>(item?.color ?? 'yellow');
  const [expiry, setExpiry] = useState<Expiry>(item ? (item.expiresOn ? 'keep' : 'none') : 'week');

  const today = todayIso();
  const expiresOn = (): string | null | undefined => {
    switch (expiry) {
      case 'keep':
        return undefined; // unverändert lassen
      case 'today':
        return today;
      case 'week':
        return addDays(today, 7);
      case 'month':
        return addDays(today, 30);
      case 'none':
        return null;
    }
  };
  const preview = expiresOn();
  const footer =
    preview === undefined
      ? `Sichtbar bis ${formatDayMonth(item!.expiresOn!)}.`
      : preview === null
        ? 'Bleibt hängen, bis jemand sie abnimmt.'
        : preview === today
          ? 'Verschwindet heute um Mitternacht.'
          : `Sichtbar bis ${formatDayMonth(preview)}.`;

  const options: { value: Expiry; label: string }[] = [
    ...(item?.expiresOn ? [{ value: 'keep' as const, label: `Bis ${formatDayMonth(item.expiresOn).replace(/ .*/, '')}.` }] : []),
    { value: 'today', label: 'Heute' },
    { value: 'week', label: '1 Woche' },
    { value: 'month', label: '1 Monat' },
    { value: 'none', label: 'Immer' },
  ];

  return (
    <Sheet
      title={item ? 'Notiz' : 'Neue Notiz'}
      onClose={editor.close}
      action={{
        label: item ? 'Sichern' : 'Anpinnen',
        onClick: () => editor.save({ text, color, ...(preview === undefined ? {} : { expiresOn: preview }) }),
        disabled: editor.busy || !text.trim(),
      }}
    >
      <div class={`note note-${color} note-editor`}>
        <textarea
          value={text}
          placeholder="Nachricht an die Familie …"
          maxLength={280}
          rows={5}
          autoFocus={!item}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
        <span class="note-count">{280 - text.length}</span>
      </div>

      <p class="group-title">Farbe</p>
      <div class="color-picker note-colors">
        {COLORS.map((c) => (
          <button type="button" class={`note-${c.value}${c.value === color ? ' active' : ''}`} onClick={() => setColor(c.value)} aria-label={c.label} />
        ))}
      </div>

      <p class="group-title">Hängen lassen</p>
      <Segmented<Expiry> value={expiry} onChange={setExpiry} options={options} />
      <p class="group-footer expiry-footer">{footer}</p>

      <ErrorText message={editor.error} />
      {item && (
        <>
          <p class="group-footer center">
            <Meta meta={item.meta} />
          </p>
          <DangerButton label="Notiz abnehmen" onClick={() => editor.remove('Diese Notiz wirklich abnehmen?')} />
        </>
      )}
    </Sheet>
  );
}
