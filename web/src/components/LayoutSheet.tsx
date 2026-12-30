import { useState } from 'preact/hooks';
import { useStore } from '../lib/store.tsx';
import { arrange, move } from '../lib/layout.ts';
import { Sheet } from './Sheet.tsx';
import { ErrorText, Group } from './Form.tsx';

type Part = { order: string[]; hidden: string[] };

interface Props {
  onClose: () => void;
  /** Andere Liste als die Kacheln der Übersicht (z. B. Karten auf „Zuhause“) */
  items?: { id: string; title: string }[];
  current?: Part | null;
  onSave?: (part: Part | null) => Promise<void>;
  intro?: string;
}

/** „Ansicht anpassen“: Kacheln mit ↑/↓ sortieren und ein- oder ausblenden. Gilt für den angemeldeten Benutzer. */
export function LayoutSheet({ onClose, items, current, onSave, intro }: Props) {
  const { auth, modules, defaultOrder, saveLayout } = useStore();
  const ids = items ? items.map((i) => i.id) : defaultOrder;
  const part = items ? (current ?? null) : auth.layout;
  const titleOf = (id: string) => (items ? items.find((i) => i.id === id)?.title : modules[id]?.title) ?? id;
  const [list, setList] = useState(() => arrange(ids, part));
  const [hidden, setHidden] = useState(() => new Set(part?.hidden ?? []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (next: Part | null) => {
    setBusy(true);
    setError(null);
    try {
      // Übersicht speichern, ohne die Ansicht von „Zuhause“ zu verlieren (und umgekehrt)
      if (onSave) await onSave(next);
      else {
        const home = auth.layout?.home ?? null;
        await saveLayout(next ? { ...next, home } : home ? { order: [], hidden: [], home } : null);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Speichern hat nicht geklappt.');
      setBusy(false);
    }
  };

  const toggle = (id: string, visible: boolean) => {
    const next = new Set(hidden);
    if (visible) next.delete(id);
    else next.add(id);
    setHidden(next);
  };

  return (
    <Sheet
      title="Ansicht anpassen"
      onClose={onClose}
      action={{ label: 'Sichern', disabled: busy, onClick: () => void run({ order: list, hidden: [...hidden] }) }}
    >
      <p class="sheet-intro">
        {intro ??
          'Reihenfolge mit ↑ und ↓ ändern, Kacheln mit dem Schalter ein- oder ausblenden. Die Ansicht gilt für dich auf allen Geräten, auf denen du angemeldet bist.'}
      </p>
      <Group>
        {list.map((id, i) => {
          const title = titleOf(id);
          const visible = !hidden.has(id);
          return (
            <div class={`row layout-row${visible ? '' : ' layout-hidden'}`} key={id}>
              <span class="layout-title">{title}</span>
              <span class="layout-actions">
                <button type="button" class="icon-button" disabled={i === 0} onClick={() => setList(move(list, i, -1))} aria-label={`${title} nach oben`}>
                  ↑
                </button>
                <button
                  type="button"
                  class="icon-button"
                  disabled={i === list.length - 1}
                  onClick={() => setList(move(list, i, 1))}
                  aria-label={`${title} nach unten`}
                >
                  ↓
                </button>
                <input
                  type="checkbox"
                  class="switch"
                  role="switch"
                  checked={visible}
                  aria-label={`${title} anzeigen`}
                  onChange={(e) => toggle(id, (e.target as HTMLInputElement).checked)}
                />
              </span>
            </div>
          );
        })}
      </Group>
      <Group>
        <button type="button" class="row row-button accent" disabled={busy} onClick={() => void run(null)}>
          Standardansicht wiederherstellen
        </button>
      </Group>
      <ErrorText message={error} />
    </Sheet>
  );
}
