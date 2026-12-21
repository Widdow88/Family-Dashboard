import { useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import { useModule, useStore } from '../lib/store.tsx';
import type { HomeData, HomeDevice } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Group } from '../components/Form.tsx';
import { HomeDeviceSheet } from '../components/HomeDeviceSheet.tsx';

type Action = 'on' | 'off' | 'open' | 'close' | 'stop' | 'position';

const COVER_TEXT: Record<NonNullable<HomeDevice['cover']>['state'], string> = {
  open: 'Oben',
  closed: 'Unten',
  opening: 'Fährt hoch …',
  closing: 'Fährt runter …',
  stopped: 'Angehalten',
};

const watts = (w: number | null) => (w === null ? null : w >= 1000 ? `${(w / 1000).toFixed(1).replace('.', ',')} kW` : `${Math.round(w)} W`);

/** Seite „Zuhause“: Garagentor, Leinwand, Schalter. Schalten braucht eine Anmeldung, Geräte pflegen nur Admins. */
export function HomePage() {
  const state = useModule<HomeData>('home');
  const { auth, ensureLogin } = useStore();
  const [editing, setEditing] = useState<HomeDevice | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: number; text: string } | null>(null);
  const devices = state?.data?.devices ?? [];
  const isAdmin = auth.user?.role === 'admin';

  const act = async (d: HomeDevice, action: Action) => {
    const user = auth.user ?? (await ensureLogin());
    if (!user) return;
    setBusy(`${d.id}:${action}`);
    setError(null);
    try {
      await api.post(`/api/home/devices/${d.id}/action`, { action });
    } catch (err) {
      setError({ id: d.id, text: err instanceof Error ? err.message : 'Hat nicht geklappt.' });
    } finally {
      setBusy(null);
    }
  };
  const isBusy = (d: HomeDevice, action?: Action) => (action ? busy === `${d.id}:${action}` : busy?.startsWith(`${d.id}:`) === true);
  const errorFor = (d: HomeDevice) => (error?.id === d.id ? error.text : !d.online ? (d.error ?? 'Nicht erreichbar.') : d.error);

  const garages = devices.filter((d) => d.kind === 'garage');
  const covers = devices.filter((d) => d.kind === 'cover');
  const switches = devices.filter((d) => d.kind === 'switch');

  if (!state) {
    return <p class="page-note">{auth.user ? 'Die Seite „Zuhause“ ist für dich nicht freigegeben.' : 'Bitte anmelden, um „Zuhause“ zu sehen.'}</p>;
  }

  return (
    <>
      {state?.data && !devices.length && (
        <p class="page-note">{isAdmin ? 'Noch keine Geräte. Unten „Gerät hinzufügen“ antippen.' : 'Noch keine Geräte eingerichtet.'}</p>
      )}
      <main class="grid">
        {garages.map((d) => {
          const open = d.garage === 'open';
          const closed = d.garage === 'closed';
          return (
            <Tile key={d.id} title={d.name} icon="🚗" tint={open ? 'var(--orange)' : closed ? 'var(--green)' : 'var(--text-2)'}>
              <div class={`home-status${open ? ' is-open' : closed ? ' is-closed' : ''}`}>{open ? 'Offen' : closed ? 'Geschlossen' : d.online ? 'Zustand unbekannt' : '–'}</div>
              <div class="home-actions">
                <button
                  type="button"
                  class="home-button primary"
                  disabled={isBusy(d) || !d.online}
                  onClick={() => void act(d, closed ? 'open' : 'close')}
                >
                  {isBusy(d) ? '…' : closed ? 'Öffnen' : open ? 'Schließen' : 'Tor bewegen'}
                </button>
              </div>
              {d.autoClose && <p class="home-note">🌙 Schließt um {d.autoClose} Uhr automatisch, falls offen</p>}
              {errorFor(d) && <p class="tile-warning">{errorFor(d)}</p>}
            </Tile>
          );
        })}

        {covers.map((d) => (
          <Tile key={d.id} title={d.name} icon="🎬" tint="var(--purple, var(--blue))">
            <div class="home-status">
              {d.cover ? COVER_TEXT[d.cover.state] : '–'}
              {d.cover?.position !== null && d.cover?.position !== undefined && d.cover.state === 'stopped' && <span class="home-sub"> {d.cover.position} %</span>}
            </div>
            <div class="home-actions">
              <button type="button" class="home-button" disabled={!d.online || isBusy(d)} onClick={() => void act(d, 'open')} aria-label={`${d.name} hoch`}>
                ▲ Hoch
              </button>
              <button type="button" class="home-button" disabled={!d.online || isBusy(d, 'stop')} onClick={() => void act(d, 'stop')} aria-label={`${d.name} anhalten`}>
                ■ Stopp
              </button>
              {d.coverPosition !== null ? (
                <button
                  type="button"
                  class="home-button"
                  disabled={!d.online || isBusy(d)}
                  onClick={() => void act(d, 'position')}
                  aria-label={`${d.name} runter auf ${d.coverPosition} %`}
                >
                  ▼ {d.coverPosition} %
                </button>
              ) : (
                <button type="button" class="home-button" disabled={!d.online || isBusy(d)} onClick={() => void act(d, 'close')} aria-label={`${d.name} runter`}>
                  ▼ Runter
                </button>
              )}
            </div>
            {errorFor(d) && <p class="tile-warning">{errorFor(d)}</p>}
          </Tile>
        ))}

        {switches.length > 0 && (
          <Tile title="Schalter" icon="🔌" tint="var(--blue)">
            <ul class="home-switches">
              {switches.map((d) => (
                <li key={d.id}>
                  <label class="home-switch">
                    <span class="home-switch-name">
                      {d.name}
                      {(errorFor(d) || (d.on && watts(d.power))) && <span class={`home-sub${errorFor(d) ? ' warn' : ''}`}>{errorFor(d) ?? watts(d.power)}</span>}
                    </span>
                    <input
                      type="checkbox"
                      class="switch"
                      role="switch"
                      checked={d.on === true}
                      disabled={!d.online || isBusy(d)}
                      onChange={(e) => void act(d, (e.target as HTMLInputElement).checked ? 'on' : 'off')}
                    />
                  </label>
                </li>
              ))}
            </ul>
          </Tile>
        )}
      </main>

      {state?.status === 'error' && <p class="page-note">{state.message}</p>}

      {isAdmin && (
        <div class="page home-admin">
          <p class="group-title">Geräte</p>
          <Group footer="Shellys und Tuya-Steckdosen im Heimnetz. Ist ein Shelly mit Passwort geschützt, in Unraid SHELLY_PASSWORD eintragen.">
            {devices.map((d) => (
              <button type="button" class="row row-button" onClick={() => setEditing(d)}>
                <span>
                  {d.kind === 'garage' ? '🚗' : d.kind === 'cover' ? '🎬' : '🔌'} {d.name}
                </span>
                <span class="muted">{d.driver === 'tuya' ? 'Tuya · ' : ''}{d.host} ›</span>
              </button>
            ))}
            <button type="button" class="row row-button accent" onClick={() => setEditing('new')}>
              Gerät hinzufügen
            </button>
          </Group>
        </div>
      )}

      {editing && <HomeDeviceSheet device={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
