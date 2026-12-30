import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import { useNow } from '../lib/store.tsx';
import type { Appliance, ApplianceLink } from '../lib/types.ts';
import { formatTime } from '../lib/format.ts';
import { HobIcon, OvenIcon, WasherIcon } from './HomeIcons.tsx';
import { Sheet } from './Sheet.tsx';
import { ErrorText, Group } from './Form.tsx';

type Look = 'off' | 'on' | 'run' | 'done' | 'warn';

const LOOK: Record<Appliance['state'], Look> = {
  off: 'off',
  ready: 'on',
  delayed: 'on',
  run: 'run',
  pause: 'on',
  finished: 'done',
  error: 'warn',
  action: 'warn',
};

/** „1:12 h“ bzw. „42 Min.“ */
export function remaining(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} Min.`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')} h`;
}

/** Hauptzeile und Zusatz, z. B. „noch 1:12 h“ / „Baumwolle 40° · fertig um 14:35“ */
export function applianceText(a: Appliance, now: Date): { status: string; detail: string | null } {
  const left = a.finishAt ? Date.parse(a.finishAt) - now.getTime() : null;
  const until = a.finishAt && left !== null && left > 0 ? `fertig um ${formatTime(new Date(a.finishAt))}` : null;
  const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ') || null;
  switch (a.state) {
    case 'off':
      return { status: 'Aus', detail: null };
    case 'ready':
      return { status: a.kind === 'hob' ? 'An' : 'Bereit', detail: a.kind === 'oven' && a.cavity ? `${a.cavity} °C` : null };
    case 'delayed':
      return { status: 'Startet später', detail: join(a.program, until) };
    case 'pause':
      return { status: 'Pausiert', detail: join(a.program, left !== null && left > 0 ? `noch ${remaining(left)}` : null) };
    case 'run':
      if (a.kind === 'oven') {
        const temp = a.temperature ? `${a.temperature} °C` : 'Heizt';
        return {
          status: temp,
          detail: join(
            a.program,
            a.cavity && a.temperature && a.cavity < a.temperature - 5 ? `jetzt ${a.cavity} °C` : null,
            left !== null && left > 0 ? `noch ${remaining(left)}` : null,
          ),
        };
      }
      if (a.kind === 'hob') return { status: 'An', detail: a.program };
      return { status: left !== null && left > 0 ? `noch ${remaining(left)}` : 'Läuft', detail: join(a.program, until) };
    case 'finished': {
      const since = a.finishedAt ? Math.floor((now.getTime() - Date.parse(a.finishedAt)) / 60_000) : null;
      return {
        status: 'Fertig ✓',
        detail: join(
          a.program,
          since !== null ? (since < 1 ? 'gerade eben' : since < 120 ? `seit ${since} Min.` : `seit ${formatTime(new Date(a.finishedAt!))}`) : null,
        ),
      };
    }
    case 'error':
      return { status: 'Störung', detail: 'Bitte am Gerät nachsehen' };
    case 'action':
      return { status: 'Bitte nachsehen', detail: a.program };
  }
}

function Icon({ a }: { a: Appliance }) {
  const look = LOOK[a.state];
  if (a.kind === 'oven') return <OvenIcon look={look} />;
  if (a.kind === 'hob') return <HobIcon look={look === 'on' ? 'run' : look} />;
  return <WasherIcon look={look} />;
}

/** Alle Hausgeräte untereinander, ausgeschaltete grau */
export function ApplianceList({ appliances }: { appliances: Appliance[] }) {
  const now = useNow(30_000);
  return (
    <ul class="appliances">
      {appliances.map((a) => {
        const { status, detail } = applianceText(a, now);
        const look = LOOK[a.state];
        return (
          <li key={a.id} class="appliance-row">
            <Icon a={a} />
            <div class="appliance-text">
              <div class="appliance-name">{a.name}</div>
              <div class={`appliance-status ${look === 'off' ? 'off' : look === 'done' ? 'done' : look === 'warn' ? 'warn' : ''}`}>{status}</div>
              {detail && <div class="appliance-detail">{detail}</div>}
              {a.progress !== null && a.kind !== 'oven' && (
                <div class="appliance-progress" role="progressbar" aria-valuenow={a.progress} aria-valuemin={0} aria-valuemax={100}>
                  <span style={{ width: `${Math.min(100, Math.max(0, a.progress))}%` }} />
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Mit Home Connect verbinden: Code anzeigen, bei Home Connect bestätigen, fertig */
export function HomeConnectSheet({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState<ApplianceLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setLink(await api.post<ApplianceLink>('/api/appliances/link'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hat nicht geklappt.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void start();
  }, []);

  // Warten, bis der Code bei Home Connect bestätigt ist
  useEffect(() => {
    if (link?.state !== 'pending') return;
    const t = setInterval(() => {
      api
        .get<ApplianceLink>('/api/appliances/link')
        .then(setLink)
        .catch(() => {});
    }, 3000);
    return () => clearInterval(t);
  }, [link?.state]);

  return (
    <Sheet title="Home Connect" onClose={onClose}>
      <p class="sheet-intro">
        Einmal mit eurem Home-Connect-Konto verbinden, dann zeigt das Dashboard Waschmaschine, Backofen und Co. Steuern lässt sich darüber nichts.
      </p>
      {link?.state === 'pending' && (
        <Group footer="Auf „Bei Home Connect bestätigen“ tippen, mit dem Konto der Home-Connect-App anmelden und den Code bestätigen. Danach geht es hier von selbst weiter.">
          <div class="remote-code">{link.userCode}</div>
          <a class="row row-button accent" href={link.url} target="_blank" rel="noopener noreferrer">
            Bei Home Connect bestätigen
          </a>
        </Group>
      )}
      {link?.state === 'linked' && (
        <Group>
          <div class="row">Verbunden ✓ Die Geräte erscheinen gleich.</div>
        </Group>
      )}
      {(link?.state === 'failed' || error) && (
        <Group>
          <button type="button" class="row row-button accent" disabled={busy} onClick={() => void start()}>
            Neuen Code anfordern
          </button>
        </Group>
      )}
      <ErrorText message={error ?? (link?.state === 'failed' ? link.error : null)} />
      {!link && !error && <p class="muted">Lädt …</p>}
    </Sheet>
  );
}
