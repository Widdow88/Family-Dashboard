import { useEffect, useState } from 'preact/hooks';
import { api, ApiError } from '../lib/api.ts';
import { useStore } from '../lib/store.tsx';
import { formatDayMonth, formatTime, formatWeekday, toIsoDate } from '../lib/format.ts';
import type { AuditEntry } from '../lib/types.ts';
import { Avatar } from '../components/Avatar.tsx';
import { Group } from '../components/Form.tsx';

const PAGE = 50;
const ACTION_ICON: Record<AuditEntry['action'], string> = { create: '＋', update: '✎', delete: '🗑', login: '→', logout: '←' };

export function HistoryPage() {
  const { auth, ensureLogin } = useStore();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [showLogins, setShowLogins] = useState(false);

  const load = async (before?: number) => {
    try {
      const page = await api.get<AuditEntry[]>(`/api/audit?limit=${PAGE}${before ? `&before=${before}` : ''}`);
      setEntries((prev) => (before ? [...prev, ...page] : page));
      setHasMore(page.length === PAGE);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verlauf konnte nicht geladen werden.');
    }
  };

  useEffect(() => {
    if (auth.user) void load();
    else void ensureLogin();
  }, [auth.user?.id]);

  if (!auth.user) return <p class="page-note">Bitte anmelden, um den Verlauf zu sehen.</p>;

  const visible = entries.filter((e) => showLogins || (e.action !== 'login' && e.action !== 'logout'));
  const days = new Map<string, AuditEntry[]>();
  for (const e of visible) {
    const day = toIsoDate(new Date(e.at));
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  const colorOf = (id: number | null) => auth.users.find((u) => u.id === id)?.color ?? '#8e8e93';

  return (
    <div class="page">
      <label class="inline-toggle">
        <input type="checkbox" class="switch" checked={showLogins} onChange={(e) => setShowLogins((e.target as HTMLInputElement).checked)} />
        An- und Abmeldungen zeigen
      </label>
      {error && <p class="form-error">{error}</p>}
      {visible.length === 0 && !error && <p class="page-note">Noch keine Änderungen.</p>}
      {[...days.entries()].map(([day, list]) => (
        <>
          <p class="group-title">
            {formatWeekday(day)}, {formatDayMonth(day)}
          </p>
          <Group>
            {list.map((e) => (
              <div class="row history-row">
                <Avatar person={{ name: e.userName ?? '?', color: colorOf(e.userId) }} size={32} />
                <span class="history-text">
                  {e.summary}
                  <span class="muted small"> · {formatTime(new Date(e.at))}</span>
                </span>
                <span class="history-action" aria-hidden="true">
                  {ACTION_ICON[e.action]}
                </span>
              </div>
            ))}
          </Group>
        </>
      ))}
      {hasMore && (
        <button type="button" class="link-button" onClick={() => load(entries[entries.length - 1]?.id)}>
          Ältere laden
        </button>
      )}
    </div>
  );
}
