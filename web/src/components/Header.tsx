import { useNow, useStore } from '../lib/store.tsx';
import { formatFullDate, formatTime, greeting } from '../lib/format.ts';
import { UserMenu } from './UserMenu.tsx';

export function Header({ title, back, onSettings }: { title?: string; back?: boolean; onSettings: () => void }) {
  const now = useNow(1000);
  const { auth, online } = useStore();
  const name = auth.user ? `, ${auth.user.name}` : '';

  return (
    <header class="topbar">
      <div class="topbar-inner">
        {back ? (
          <a class="back-link" href="#/">
            ‹ Übersicht
          </a>
        ) : (
          <div class="topbar-date">{formatFullDate(now)}</div>
        )}
        <div class="topbar-right">
          {!online && <span class="offline">Offline</span>}
          <span class="clock">{formatTime(now)}</span>
          <button type="button" class="icon-button" onClick={onSettings} aria-label="Einstellungen für dieses Gerät">
            ⚙︎
          </button>
          <UserMenu />
        </div>
      </div>
      <h1 class="large-title">{title ?? `${greeting(now)}${name}`}</h1>
    </header>
  );
}
