import { useState } from 'preact/hooks';
import { api, ApiError } from './api.ts';
import { useStore } from './store.tsx';

/**
 * Ablauf für Bearbeiten: antippen → (falls nötig anmelden) → Blatt öffnen → sichern/löschen.
 * `editing` ist null (zu), 'new' (neuer Eintrag) oder der Eintrag selbst.
 */
export function useEditor<T extends { id: number }>(module: string) {
  const { ensureLogin } = useStore();
  const [editing, setEditing] = useState<T | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = async (item: T | 'new') => {
    if (!(await ensureLogin())) return;
    setError(null);
    setEditing(item);
  };

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setEditing(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Speichern fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  return {
    editing,
    error,
    busy,
    openNew: () => open('new'),
    openEdit: (item: T) => open(item),
    close: () => setEditing(null),
    save: (body: Record<string, unknown>) =>
      run(() =>
        editing === 'new' || editing === null
          ? api.post(`/api/${module}`, body)
          : api.patch(`/api/${module}/${editing.id}`, body),
      ),
    remove: (confirmText: string) => {
      if (editing === 'new' || editing === null) return;
      if (!confirm(confirmText)) return;
      void run(() => api.del(`/api/${module}/${(editing as T).id}`));
    },
  };
}
