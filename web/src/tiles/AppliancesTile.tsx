import { useState } from 'preact/hooks';
import { useModule, useStore } from '../lib/store.tsx';
import type { AppliancesData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { ApplianceList, HomeConnectSheet } from '../components/Appliances.tsx';

/** Hausgeräte (Home Connect): immer alle Geräte, ausgeschaltete grau. Ohne Zugangsdaten unsichtbar. */
export function AppliancesTile() {
  const state = useModule<AppliancesData>('appliances');
  const { auth } = useStore();
  const [linking, setLinking] = useState(false);
  if (!state || state.status === 'unconfigured') return null;
  const data = state.data;
  const isAdmin = auth.user?.role === 'admin';
  const running = data?.appliances.some((a) => a.state === 'run');

  return (
    <Tile title="Hausgeräte" icon="🧺" tint={running ? 'var(--blue)' : 'var(--teal)'} state={state}>
      {data && !data.linked && (
        <>
          <p class="empty">Noch nicht mit Home Connect verbunden.</p>
          {isAdmin && (
            <button type="button" class="home-button primary" onClick={() => setLinking(true)}>
              Mit Home Connect verbinden
            </button>
          )}
        </>
      )}
      {data?.linked && !data.appliances.length && <p class="empty">Keine Geräte im Home-Connect-Konto.</p>}
      {data?.linked && data.appliances.length > 0 && <ApplianceList appliances={data.appliances} />}
      {linking && <HomeConnectSheet onClose={() => setLinking(false)} />}
    </Tile>
  );
}
