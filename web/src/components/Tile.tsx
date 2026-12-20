import type { ComponentChildren } from 'preact';
import type { ModuleState } from '../lib/types.ts';
import { ago } from '../lib/format.ts';

interface TileProps {
  title: string;
  icon: string;
  /** Akzentfarbe des Titels (iOS-Systemfarbe). */
  tint?: string;
  state?: ModuleState<unknown>;
  onAdd?: () => void;
  addLabel?: string;
  wide?: boolean;
  children: ComponentChildren;
}

/** Karte für ein Modul. Zeigt bei Problemen einen Hinweis, behält aber die letzten Daten. */
export function Tile({ title, icon, tint = 'var(--blue)', state, onAdd, addLabel, wide, children }: TileProps) {
  const showBody = !state || state.data !== null;
  return (
    <section class={`tile${wide ? ' tile-wide' : ''}`} aria-label={title}>
      <header class="tile-head">
        <h2 style={{ color: tint }}>
          <span aria-hidden="true">{icon}</span> {title}
        </h2>
        {onAdd && (
          <button type="button" class="round-button" onClick={onAdd} aria-label={addLabel ?? `${title} hinzufügen`}>
            +
          </button>
        )}
      </header>
      {state?.status === 'loading' && !state.data && <p class="muted">Lädt …</p>}
      {state?.status === 'unconfigured' && <p class="muted">{state.message}</p>}
      {showBody && children}
      {(state?.status === 'error' || state?.status === 'stale') && (
        <p class="tile-warning">
          {state.status === 'error' ? state.message : 'Daten sind nicht aktuell.'}
          {state.updatedAt && ` Stand: ${ago(state.updatedAt)}.`}
        </p>
      )}
    </section>
  );
}
