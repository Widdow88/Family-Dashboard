import { useState } from 'preact/hooks';
import { useModule, useStore } from '../lib/store.tsx';
import { api, ApiError } from '../lib/api.ts';
import { ago } from '../lib/format.ts';
import type { ShoppingData, ShoppingItem } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { ErrorText, Field, Group } from '../components/Form.tsx';

const message = (err: unknown) => (err instanceof ApiError ? err.message : 'Das hat nicht geklappt.');

export function ShoppingTile() {
  const state = useModule<ShoppingData>('bring');
  const { ensureLogin } = useStore();
  const [adding, setAdding] = useState(false);
  // Abgehakte Artikel kurz durchgestrichen zeigen, dann verschwinden sie (Bring! verschiebt sie nach „Zuletzt gekauft“).
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const items = state?.data?.items ?? [];

  const key = (i: ShoppingItem) => i.uuid || i.name;

  const check = async (item: ShoppingItem) => {
    if (checked[key(item)]) return;
    if (!(await ensureLogin())) return;
    setError(null);
    setChecked((c) => ({ ...c, [key(item)]: true }));
    try {
      await api.post('/api/bring/items/done', { uuid: item.uuid, name: item.name, spec: item.spec });
    } catch (err) {
      setError(message(err));
    } finally {
      setTimeout(() => setChecked(({ [key(item)]: _, ...rest }) => rest), 800);
    }
  };

  const openAdd = async () => {
    if (await ensureLogin()) setAdding(true);
  };

  const title = items.length ? `Einkaufsliste · ${items.length}` : 'Einkaufsliste';

  return (
    <Tile title={title} icon="🛒" tint="var(--teal)" state={state} onAdd={openAdd} addLabel="Etwas auf die Einkaufsliste setzen">
      {state?.data && items.length === 0 && (
        <button type="button" class="empty" onClick={openAdd}>
          Alles eingekauft 🎉 Tippe hier, um etwas aufzuschreiben.
        </button>
      )}
      {items.length > 0 && (
        <ul class="list">
          {items.map((item) => {
            const done = checked[key(item)] ?? false;
            return (
              <li class={`todo${done ? ' todo-checked' : ''}`}>
                <button
                  type="button"
                  class="check"
                  role="checkbox"
                  aria-checked={done}
                  aria-label={`„${item.name}“ eingekauft`}
                  onClick={() => check(item)}
                >
                  <span class="check-circle" />
                </button>
                <button type="button" class="todo-main" onClick={() => check(item)}>
                  <span class="list-title todo-title">{item.name}</span>
                  {(item.spec || item.addedBy) && (
                    <span class="list-sub todo-sub">
                      {item.spec && <span>{item.spec}</span>}
                      {item.addedBy && item.addedAt && (
                        <span class="todo-person">
                          <span class="meta-dot" style={{ background: item.addedBy.color }} />
                          {item.addedBy.name} · {ago(item.addedAt)}
                        </span>
                      )}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <ErrorText message={error} />
      {adding && <AddSheet recently={state?.data?.recently ?? []} listName={state?.data?.listName ?? 'Bring!'} onClose={() => setAdding(false)} />}
    </Tile>
  );
}

function AddSheet({ recently, listName, onClose }: { recently: ShoppingData['recently']; listName: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const [spec, setSpec] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);

  const add = async (itemName: string, itemSpec: string, close: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/bring/items', { name: itemName, spec: itemSpec });
      if (close) onClose();
      else setAdded((a) => [...a, itemName]);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const quick = recently.filter((r) => !added.includes(r.name));

  return (
    <Sheet
      title="Einkaufsliste"
      onClose={onClose}
      closeLabel={added.length ? 'Fertig' : undefined}
      action={{ label: 'Hinzufügen', onClick: () => add(name.trim(), spec.trim(), true), disabled: busy || !name.trim() }}
    >
      <Group footer={`Landet direkt in der Bring!-Liste „${listName}“.`}>
        <Field label="Artikel" value={name} onInput={setName} placeholder="z. B. Milch" maxLength={60} autoFocus />
        <Field label="Angabe" value={spec} onInput={setSpec} placeholder="optional, z. B. 2 Liter" maxLength={60} />
      </Group>
      {quick.length > 0 && (
        <>
          <p class="group-title">Zuletzt gekauft – antippen zum Hinzufügen</p>
          <div class="chips shopping-chips">
            {quick.map((r) => (
              <button type="button" class="chip" disabled={busy} onClick={() => add(r.name, r.spec, false)}>
                {r.name}
                {r.spec && <small> · {r.spec}</small>}
              </button>
            ))}
          </div>
        </>
      )}
      {added.length > 0 && <p class="group-footer center">✓ {added.join(', ')} hinzugefügt</p>}
      <ErrorText message={error} />
    </Sheet>
  );
}
