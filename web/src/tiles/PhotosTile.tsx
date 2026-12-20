import { useEffect, useState } from 'preact/hooks';
import { useModule } from '../lib/store.tsx';
import type { PhotosData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';

type Slide = PhotosData['slides'][number];

/** Wie lange ein Foto stehen bleibt */
const SLIDE_MS = 12_000;

const monthName = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' });

/** „Heute vor 3 Jahren · Urlaub Gardasee“ – bei Zufallsbildern „Urlaub Gardasee · August 2023“ */
export function caption(s: Slide): string {
  if (s.yearsAgo > 0) {
    const when = s.yearsAgo === 1 ? 'Heute vor einem Jahr' : `Heute vor ${s.yearsAgo} Jahren`;
    return [when, s.album].filter(Boolean).join(' · ');
  }
  const [y, m] = s.date.split('-').map(Number);
  const when = y && m ? monthName.format(new Date(y, m - 1, 15)) : '';
  return [s.album, when].filter(Boolean).join(' · ');
}

const src = (s: Slide) => `/api/photos/${s.id}`;

export function PhotosTile() {
  const state = useModule<PhotosData>('photos');
  const slides = state?.data?.slides ?? [];
  const [index, setIndex] = useState(0);
  const [full, setFull] = useState(false);

  // Neue Auswahl vom Server → von vorn beginnen
  useEffect(() => setIndex(0), [slides[0]?.id]);

  useEffect(() => {
    if (slides.length < 2 || full) return;
    const timer = setInterval(() => {
      if (!document.hidden) setIndex((i) => (i + 1) % slides.length);
    }, SLIDE_MS);
    return () => clearInterval(timer);
  }, [slides.length, full]);

  // Nächstes Foto vorladen, damit der Wechsel ohne Ruckeln klappt
  useEffect(() => {
    if (slides.length < 2) return;
    const img = new Image();
    img.src = src(slides[(index + 1) % slides.length]);
  }, [index, slides]);

  const current = slides.length ? slides[index % slides.length] : null;
  const step = (d: number) => setIndex((i) => (i + d + slides.length) % slides.length);

  // Ohne eingebundenen Fotoordner bleibt die Kachel unsichtbar (Fotos sind optional).
  if (!state || state.status === 'unconfigured') return null;

  return (
    <Tile title="Fotos" icon="🖼️" tint="var(--purple)" state={state} wide>
      {state?.data && !current && <p class="empty">Im Fotoordner sind noch keine Bilder (JPG, PNG, WebP).</p>}
      {current && (
        <button type="button" class="photo-frame" onClick={() => setFull(true)} aria-label="Foto groß anzeigen">
          {slides.map((s, i) =>
            // Nur aktuelles und vorheriges Bild im DOM: weicher Übergang, wenig Speicher
            i === index % slides.length || i === (index - 1 + slides.length) % slides.length ? (
              <img key={s.id} src={src(s)} alt={caption(s) || 'Familienfoto'} class={`photo${i === index % slides.length ? ' photo-active' : ''}`} decoding="async" />
            ) : null,
          )}
          {caption(current) && <span class="photo-caption">{caption(current)}</span>}
        </button>
      )}
      {full && current && (
        <div class="photo-full" role="dialog" aria-label="Foto" onClick={(e) => e.target === e.currentTarget && setFull(false)}>
          <img src={src(current)} alt={caption(current) || 'Familienfoto'} />
          {caption(current) && <span class="photo-full-caption">{caption(current)}</span>}
          <button type="button" class="photo-nav photo-prev" onClick={() => step(-1)} aria-label="Vorheriges Foto">
            ‹
          </button>
          <button type="button" class="photo-nav photo-next" onClick={() => step(1)} aria-label="Nächstes Foto">
            ›
          </button>
          <button type="button" class="photo-close" onClick={() => setFull(false)}>
            Fertig
          </button>
        </div>
      )}
    </Tile>
  );
}
