import { useEffect, useState } from 'preact/hooks';
import { useModule, useNow } from '../lib/store.tsx';
import type { DoorbellData } from '../lib/types.ts';
import { formatTime, toIsoDate } from '../lib/format.ts';
import { Tile } from '../components/Tile.tsx';

type Ring = DoorbellData['rings'][number];

/** So lange gilt ein Klingeln als „gerade eben“ und die Kachel hebt es hervor */
const FRESH_MS = 3 * 60_000;
const dayMonth = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' });

/** „gerade eben“, „vor 5 Min.“, „heute, 14:32“, „gestern, 18:10“, „am 3. Dezember, 9:15“ */
export function ringLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return 'gerade eben';
  if (minutes < 60) return `vor ${minutes} Min.`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (toIsoDate(at) === toIsoDate(now)) return `heute, ${formatTime(at)}`;
  if (toIsoDate(at) === toIsoDate(yesterday)) return `gestern, ${formatTime(at)}`;
  return `am ${dayMonth.format(at)}, ${formatTime(at)}`;
}

const src = (r: Ring) => `/api/doorbell/${r.id}.jpg`;

export function DoorbellTile() {
  const state = useModule<DoorbellData>('doorbell');
  const now = useNow(30_000);
  const rings = state?.data?.rings ?? [];
  const [selected, setSelected] = useState<number | null>(null);
  const [full, setFull] = useState(false);

  // Neues Klingeln → automatisch das neueste zeigen
  useEffect(() => setSelected(null), [rings[0]?.id]);

  // Aus der Mitteilung geöffnet (#/klingel): neuestes Bild gleich groß zeigen
  useEffect(() => {
    const check = () => {
      if (location.hash !== '#/klingel' || !rings[0]?.photo) return;
      setSelected(null);
      setFull(true);
      history.replaceState(null, '', '/');
      // Route der App zurück auf die Übersicht (replaceState allein meldet das nicht)
      dispatchEvent(new HashChangeEvent('hashchange'));
    };
    check();
    addEventListener('hashchange', check);
    return () => removeEventListener('hashchange', check);
  }, [rings[0]?.id]);

  // Ohne Türklingel bleibt die Kachel unsichtbar (optional wie die Fotos).
  if (!state || state.status === 'unconfigured') return null;

  const current = rings.find((r) => r.id === selected) ?? rings[0] ?? null;
  const fresh = rings[0] && now.getTime() - Date.parse(rings[0].at) < FRESH_MS;

  return (
    <Tile title={fresh ? 'Es hat geklingelt' : 'Haustür'} icon="🔔" tint={fresh ? 'var(--orange)' : 'var(--teal)'} state={state}>
      {state.data && !current && <p class="empty">Hier erscheint, wer zuletzt geklingelt hat.</p>}
      {current &&
        (current.photo ? (
          <button type="button" class={`photo-frame doorbell-frame${fresh && current === rings[0] ? ' doorbell-fresh' : ''}`} onClick={() => setFull(true)} aria-label="Bild groß anzeigen">
            <img src={src(current)} alt={`Haustür, ${ringLabel(current.at, now)}`} class="photo photo-active" decoding="async" />
            <span class="photo-caption">{ringLabel(current.at, now)}</span>
          </button>
        ) : (
          <p class="doorbell-nophoto">
            <span class="doorbell-time">{ringLabel(current.at, now)}</span>
            <span class="muted">ohne Bild</span>
          </p>
        ))}
      {rings.length > 1 && (
        <div class="chips chips-wrap doorbell-list" aria-label="Frühere Besuche">
          {rings.slice(0, 6).map((r) => (
            <button
              type="button"
              key={r.id}
              class={`chip${r.id === current?.id ? ' active' : ''}`}
              onClick={() => setSelected(r.id)}
            >
              {ringLabel(r.at, now)}
            </button>
          ))}
        </div>
      )}
      {full && current?.photo && (
        <div class="photo-full" role="dialog" aria-label="Haustür" onClick={(e) => e.target === e.currentTarget && setFull(false)}>
          <img src={src(current)} alt="Haustür" />
          <span class="photo-full-caption">{ringLabel(current.at, now)}</span>
          <button type="button" class="photo-close" onClick={() => setFull(false)}>
            Fertig
          </button>
        </div>
      )}
    </Tile>
  );
}
