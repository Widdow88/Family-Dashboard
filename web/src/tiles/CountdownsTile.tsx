import { useState } from 'preact/hooks';
import { useModule } from '../lib/store.tsx';
import { useEditor } from '../lib/editor.ts';
import { formatDayMonth, formatWeekday, inDays, parseDate, toIsoDate } from '../lib/format.ts';
import type { Countdown, CountdownsData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Meta } from '../components/Meta.tsx';
import { DangerButton, ErrorText, Field, Group } from '../components/Form.tsx';

const EMOJI_SUGGESTIONS = ['🏖️', '✈️', '🎄', '🎂', '🎉', '⛷️', '🏕️', '🎒', '🏰', '⚽️'];

export function CountdownsTile() {
  const state = useModule<CountdownsData>('countdowns');
  const editor = useEditor<Countdown>('countdowns');
  const items = state?.data?.upcoming ?? [];
  const past = state?.data?.past ?? [];
  const [showPast, setShowPast] = useState(false);

  return (
    <Tile title="Countdowns" icon="⏳" tint="var(--orange)" state={state} onAdd={editor.openNew} addLabel="Countdown hinzufügen">
      {items.length === 0 ? (
        <button type="button" class="empty" onClick={editor.openNew}>
          Noch nichts geplant. Tippe hier, um z. B. den nächsten Urlaub einzutragen.
        </button>
      ) : (
        <ul class="list">
          {items.map((c, i) => (
            <li>
              <button type="button" class={`list-row${i === 0 ? ' list-row-hero' : ''}`} onClick={() => editor.openEdit(c)}>
                <span class="list-emoji">{c.emoji || '📅'}</span>
                <span class="list-main">
                  <span class="list-title">{c.title}</span>
                  <span class="list-sub">
                    {formatWeekday(c.date)}, {formatDayMonth(c.date)}
                  </span>
                </span>
                <span class="countdown-number">
                  {c.daysLeft === 0 ? (
                    <strong>Heute! 🎉</strong>
                  ) : (
                    <>
                      <strong>{c.daysLeft}</strong>
                      <small>{c.daysLeft === 1 ? 'Tag' : 'Tage'}</small>
                    </>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {past.length > 0 && (
        <button type="button" class="link-button small" onClick={() => setShowPast(true)}>
          Vergangene anzeigen ({past.length})
        </button>
      )}
      {showPast && !editor.editing && (
        <Sheet title="Vergangene Countdowns" onClose={() => setShowPast(false)}>
          <Group footer="Antippen zum Ändern oder Löschen.">
            {past.map((c) => (
              <button type="button" class="row row-button" onClick={() => editor.openEdit(c)}>
                <span>
                  {c.emoji || '📅'} {c.title}
                </span>
                <span class="muted">{inDays(c.daysLeft)}</span>
              </button>
            ))}
          </Group>
        </Sheet>
      )}
      {editor.editing && <CountdownSheet editor={editor} />}
    </Tile>
  );
}

function CountdownSheet({ editor }: { editor: ReturnType<typeof useEditor<Countdown>> }) {
  const item = editor.editing === 'new' ? null : editor.editing;
  const [title, setTitle] = useState(item?.title ?? '');
  const [date, setDate] = useState(item?.date ?? '');
  const [emoji, setEmoji] = useState(item?.emoji ?? '');

  return (
    <Sheet
      title={item ? 'Countdown' : 'Neuer Countdown'}
      onClose={editor.close}
      action={{ label: 'Sichern', onClick: () => editor.save({ title, date, emoji }), disabled: editor.busy || !title.trim() || !date }}
    >
      <Group footer={date ? `Das ist ${inDays(daysFromToday(date))}.` : undefined}>
        <Field label="Titel" value={title} onInput={setTitle} placeholder="z. B. Sommerurlaub" maxLength={60} autoFocus={!item} />
        <Field label="Datum" type="date" value={date} onInput={setDate} />
      </Group>
      <p class="group-title">Symbol</p>
      <div class="emoji-picker">
        {EMOJI_SUGGESTIONS.map((e) => (
          <button type="button" class={e === emoji ? 'active' : ''} onClick={() => setEmoji(e === emoji ? '' : e)} aria-label={`Symbol ${e}`}>
            {e}
          </button>
        ))}
      </div>
      <ErrorText message={editor.error} />
      {item && (
        <>
          <p class="group-footer center"><Meta meta={item.meta} /></p>
          <DangerButton label="Countdown löschen" onClick={() => editor.remove(`„${item.title}“ wirklich löschen?`)} />
        </>
      )}
    </Sheet>
  );
}

function daysFromToday(isoDate: string): number {
  return Math.round((parseDate(isoDate).getTime() - parseDate(toIsoDate(new Date())).getTime()) / 86_400_000);
}
