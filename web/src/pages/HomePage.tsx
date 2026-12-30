import { useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import { useModule, useStore } from '../lib/store.tsx';
import type { AppliancesData, HomeData, HomeDevice } from '../lib/types.ts';
import { ApplianceList, HomeConnectSheet } from '../components/Appliances.tsx';
import type { ComponentChildren, JSX } from 'preact';
import { visibleTiles } from '../lib/layout.ts';
import { LayoutSheet } from '../components/LayoutSheet.tsx';

type Card = { key: string; title: string; node: JSX.Element };
import { GarageIcon, LampIcon, PlugIcon, ScreenIcon } from '../components/HomeIcons.tsx';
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

/** Angehalten ganz oben/unten heißt einfach „Oben“/„Unten“ */
const coverState = (c: NonNullable<HomeDevice['cover']>) =>
  c.state === 'stopped' && c.position !== null ? (c.position >= 99 ? 'open' : c.position <= 1 ? 'closed' : 'stopped') : c.state;

const watts = (w: number | null) => (w === null ? null : w >= 1000 ? `${(w / 1000).toFixed(1).replace('.', ',')} kW` : `${Math.round(w)} W`);

/** Schlichte Karte: Überschrift einheitlich klein und grau, Zustand zeigen die Symbole */
function HomeCard({ title, actions, children }: { title: string; actions?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section class="tile home-card" aria-label={title}>
      <header class="home-card-head">
        <h2 class="home-card-title">{title}</h2>
        {actions}
      </header>
      {children}
    </section>
  );
}

/** Seite „Zuhause“: Garagentor, Leinwand, Schalter. Schalten braucht eine Anmeldung, Geräte pflegen nur Admins. */
export function HomePage() {
  const state = useModule<HomeData>('home');
  const appliances = useModule<AppliancesData>('appliances');
  const [linking, setLinking] = useState(false);
  const [arranging, setArranging] = useState(false);
  const { auth, ensureLogin, saveLayout } = useStore();
  const [editing, setEditing] = useState<HomeDevice | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [manage, setManage] = useState(false);
  const [areaError, setAreaError] = useState<{ area: string; text: string } | null>(null);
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
  const actAll = async (area: string, action: 'on' | 'off') => {
    const user = auth.user ?? (await ensureLogin());
    if (!user) return;
    setBusy(`area:${area}`);
    setError(null);
    try {
      const res = await api.post<{ failed: string[] }>('/api/home/areas/action', { area, action });
      if (res.failed.length) setAreaError({ area, text: `Nicht erreichbar: ${res.failed.join(', ')}` });
      else setAreaError(null);
    } catch (err) {
      setAreaError({ area, text: err instanceof Error ? err.message : 'Hat nicht geklappt.' });
    } finally {
      setBusy(null);
    }
  };
  const unlink = async () => {
    if (!confirm('Verbindung zu Home Connect trennen? Die Hausgeräte verschwinden dann aus dem Dashboard.')) return;
    await api.del('/api/appliances/link').catch(() => {});
  };
  const isBusy = (d: HomeDevice, action?: Action) => (action ? busy === `${d.id}:${action}` : busy?.startsWith(`${d.id}:`) === true);
  const errorFor = (d: HomeDevice) => (error?.id === d.id ? error.text : !d.online ? (d.error ?? 'Nicht erreichbar.') : d.error);

  const garages = devices.filter((d) => d.kind === 'garage');
  const covers = devices.filter((d) => d.kind === 'cover');
  // Schalter nach Bereich, in der Reihenfolge der Geräte (erster Eintrag bestimmt die Position der Karte)
  const areas = new Map<string, HomeDevice[]>();
  for (const d of devices) {
    if (d.kind !== 'switch') continue;
    const key = d.area ?? 'Schalter';
    areas.set(key, [...(areas.get(key) ?? []), d]);
  }

  /** Karten der Seite (Schlüssel für die eigene Ansicht: device:<id>, area:<Name>, appliances) */
  const cards: Card[] = [
    ...garages.map((d): Card => {
      const open = d.garage === 'open';
      const closed = d.garage === 'closed';
      return {
        key: `device:${d.id}`,
        title: d.name,
        node: (
          <HomeCard key={`device:${d.id}`} title={d.name}>
            <div class="home-hero">
              <GarageIcon state={d.garage} />
              <div>
                <div class="home-status">{open ? 'Offen' : closed ? 'Geschlossen' : d.online ? 'Unbekannt' : '–'}</div>
                {d.autoClose && <div class="home-sub">Schließt um {d.autoClose} Uhr automatisch</div>}
              </div>
            </div>
            <div class="home-actions">
              <button type="button" class="home-button" disabled={isBusy(d) || !d.online} onClick={() => void act(d, closed ? 'open' : 'close')}>
                {isBusy(d) ? '…' : closed ? 'Öffnen' : open ? 'Schließen' : 'Tor bewegen'}
              </button>
            </div>
            {errorFor(d) && <p class="tile-warning">{errorFor(d)}</p>}
          </HomeCard>
        ),
      };
    }),
    ...covers.map((d): Card => {
      const cs = d.cover ? coverState(d.cover) : null;
      const down = cs === 'closed' || cs === 'closing' || (cs === 'stopped' && (d.cover?.position ?? 100) < 90);
      return {
        key: `device:${d.id}`,
        title: d.name,
        node: (
          <HomeCard key={`device:${d.id}`} title={d.name}>
            <div class="home-hero">
              <ScreenIcon down={down} />
              <div>
                <div class="home-status">{d.cover ? COVER_TEXT[coverState(d.cover)] : '–'}</div>
                {d.cover && coverState(d.cover) === 'stopped' && d.cover.position !== null && <div class="home-sub">{d.cover.position} %</div>}
              </div>
            </div>
            <div class="home-actions">
              <button type="button" class="home-button" disabled={!d.online || isBusy(d)} onClick={() => void act(d, 'open')} aria-label={`${d.name} hoch`}>
                ▲ Hoch
              </button>
              <button
                type="button"
                class="home-button"
                disabled={!d.online || isBusy(d, 'stop')}
                onClick={() => void act(d, 'stop')}
                aria-label={`${d.name} anhalten`}
              >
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
                <button
                  type="button"
                  class="home-button"
                  disabled={!d.online || isBusy(d)}
                  onClick={() => void act(d, 'close')}
                  aria-label={`${d.name} runter`}
                >
                  ▼ Runter
                </button>
              )}
            </div>
            {errorFor(d) && <p class="tile-warning">{errorFor(d)}</p>}
          </HomeCard>
        ),
      };
    }),
    ...(appliances?.data?.linked && appliances.data.appliances.length > 0
      ? [
          {
            key: 'appliances',
            title: 'Hausgeräte',
            node: (
              <HomeCard key="appliances" title="Hausgeräte">
                <ApplianceList appliances={appliances.data.appliances} />
                {appliances.status === 'error' && <p class="tile-warning">{appliances.message}</p>}
              </HomeCard>
            ),
          },
        ]
      : []),
    ...[...areas].map(
      ([area, list]): Card => ({
        key: `area:${area}`,
        title: area,
        node: (
          <HomeCard
            key={`area:${area}`}
            title={area}
            actions={
              // Nur bei reinen Lampen-Karten: „alle aus“ bei Druckern o. Ä. wäre gefährlich
              list.length > 1 &&
              list.every((d) => d.icon === 'lamp') && (
                <div class="home-all">
                  <button type="button" class="home-all-button" disabled={busy === `area:${area}`} onClick={() => void actAll(area, 'on')}>
                    Alle an
                  </button>
                  <button type="button" class="home-all-button" disabled={busy === `area:${area}`} onClick={() => void actAll(area, 'off')}>
                    Alle aus
                  </button>
                </div>
              )
            }
          >
            <ul class="home-switches">
              {list.map((d) => (
                <li key={d.id}>
                  <label class="home-switch">
                    {d.icon === 'lamp' ? <LampIcon on={d.on === true} /> : <PlugIcon on={d.on === true} />}
                    <span class="home-switch-name">
                      {d.name}
                      {(errorFor(d) || (d.on && watts(d.power))) && (
                        <span class={`home-sub${errorFor(d) ? ' warn' : ''}`}>{errorFor(d) ?? watts(d.power)}</span>
                      )}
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
            {areaError?.area === area && <p class="tile-warning">{areaError.text}</p>}
          </HomeCard>
        ),
      }),
    ),
  ];
  const homeLayout = auth.layout?.home ?? null;
  const shown = visibleTiles(
    cards.map((c) => c.key),
    homeLayout,
  ).map((k) => cards.find((c) => c.key === k)!);

  if (!state) {
    return <p class="page-note">{auth.user ? 'Die Seite „Zuhause“ ist für dich nicht freigegeben.' : 'Bitte anmelden, um „Zuhause“ zu sehen.'}</p>;
  }

  return (
    <>
      {state?.data && !devices.length && (
        <p class="page-note">{isAdmin ? 'Noch keine Geräte. Unten „Geräte verwalten“ → „Gerät hinzufügen“.' : 'Noch keine Geräte eingerichtet.'}</p>
      )}
      <main class="grid">{shown.map((c) => c.node)}</main>

      {state?.status === 'error' && <p class="page-note">{state.message}</p>}

      {auth.user && cards.length > 1 && (
        <div class="page home-admin">
          <Group>
            <button type="button" class="row row-button" onClick={() => setArranging(true)}>
              <span>Ansicht anpassen</span>
              <span class="muted">›</span>
            </button>
          </Group>
        </div>
      )}

      {isAdmin && (
        <div class="page home-admin">
          <Group>
            <button type="button" class="row row-button" aria-expanded={manage} onClick={() => setManage(!manage)}>
              <span>Geräte verwalten</span>
              <span class="muted">
                {devices.length} {manage ? '⌃' : '⌄'}
              </span>
            </button>
          </Group>
          {manage && appliances && appliances.status !== 'unconfigured' && (
            <Group footer="Hausgeräte von Bosch und Siemens (Waschmaschine, Backofen, Kochfeld). Nur anzeigen, nicht steuern.">
              {appliances.data?.linked ? (
                <button type="button" class="row row-button" onClick={() => void unlink()}>
                  <span>Home Connect</span>
                  <span class="muted">verbunden · Trennen</span>
                </button>
              ) : (
                <button type="button" class="row row-button accent" onClick={() => setLinking(true)}>
                  Mit Home Connect verbinden
                </button>
              )}
            </Group>
          )}
          {manage && (
            <Group footer="Shellys und Tuya-Steckdosen im Heimnetz. Ist ein Shelly mit Passwort geschützt, in Unraid SHELLY_PASSWORD eintragen.">
              {devices.map((d) => (
                <button type="button" class="row row-button" onClick={() => setEditing(d)}>
                  <span>
                    {d.name}
                    {d.kind === 'switch' && <span class="muted"> · {d.area ?? 'Schalter'}</span>}
                  </span>
                  <span class="muted">
                    {d.driver === 'tuya' ? 'Tuya · ' : ''}
                    {d.host} ›
                  </span>
                </button>
              ))}
              <button type="button" class="row row-button accent" onClick={() => setEditing('new')}>
                Gerät hinzufügen
              </button>
            </Group>
          )}
        </div>
      )}

      {arranging && (
        <LayoutSheet
          items={cards.map((c) => ({ id: c.key, title: c.title }))}
          current={auth.layout?.home ?? null}
          onSave={(home) => saveLayout({ order: auth.layout?.order ?? [], hidden: auth.layout?.hidden ?? [], home })}
          intro="Reihenfolge der Karten auf „Zuhause“ mit ↑ und ↓ ändern, Karten mit dem Schalter ein- oder ausblenden. Gilt für dich auf allen Geräten."
          onClose={() => setArranging(false)}
        />
      )}
      {linking && <HomeConnectSheet onClose={() => setLinking(false)} />}
      {editing && (
        <HomeDeviceSheet
          device={editing === 'new' ? null : editing}
          areas={[...new Set(devices.map((d) => d.area).filter((a): a is string => !!a))]}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
