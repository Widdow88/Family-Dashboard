import { useNow, useStore } from '../lib/store.tsx';
import type { HomeData } from '../lib/types.ts';
import { formatFullDate, formatTime, greeting } from '../lib/format.ts';
import { UserMenu } from './UserMenu.tsx';

export function Header({ title, back, onSettings }: { title?: string; back?: boolean; onSettings: () => void }) {
  const now = useNow(1000);
  const { auth, online, modules } = useStore();
  // Seite „Zuhause“ nur anbieten, wenn es Geräte gibt (Admins sehen sie zum Einrichten immer)
  const home = modules.home?.data as HomeData | null | undefined;
  // Der Server liefert „home“ nur an Personen mit Freigabe
  const showHome = !back && auth.user?.home === true && modules.home !== undefined && ((home?.devices.length ?? 0) > 0 || auth.user.role === 'admin');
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
          {showHome && (
            <a class="icon-button" href="#/zuhause" aria-label="Zuhause: Garagentor, Leinwand, Schalter">
              🏠
            </a>
          )}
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
