import { useState } from 'preact/hooks';
import { useStore } from '../lib/store.tsx';
import { arrange, move } from '../lib/layout.ts';
import { Sheet } from './Sheet.tsx';
import { ErrorText, Group } from './Form.tsx';

/** „Ansicht anpassen“: Kacheln mit ↑/↓ sortieren und ein- oder ausblenden. Gilt für den angemeldeten Benutzer. */
export function LayoutSheet({ onClose }: { onClose: () => void }) {
  const { auth, modules, defaultOrder, saveLayout } = useStore();
  const [list, setList] = useState(() => arrange(defaultOrder, auth.layout));
  const [hidden, setHidden] = useState(() => new Set(auth.layout?.hidden ?? []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (layout: Parameters<typeof saveLayout>[0]) => {
    setBusy(true);
    setError(null);
    try {
      await saveLayout(layout);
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
        Reihenfolge mit ↑ und ↓ ändern, Kacheln mit dem Schalter ein- oder ausblenden. Die Ansicht gilt für dich auf
        allen Geräten, auf denen du angemeldet bist.
      </p>
      <Group>
        {list.map((id, i) => {
          const title = modules[id]?.title ?? id;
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
