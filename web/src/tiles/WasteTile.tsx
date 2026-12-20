import { useModule } from '../lib/store.tsx';
import { formatDayMonth, formatWeekdayShort, inDays } from '../lib/format.ts';
import type { BinType, WasteData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';

const BINS: Record<BinType, { emoji: string; color: string }> = {
  rest: { emoji: '🗑️', color: '#8e8e93' },
  bio: { emoji: '🍂', color: '#a2845e' },
  paper: { emoji: '📦', color: '#007aff' },
  yellow: { emoji: '♻️', color: '#ffcc00' },
  glass: { emoji: '🍾', color: '#34c759' },
  green: { emoji: '🌲', color: '#30b0c7' },
  hazard: { emoji: '☣️', color: '#ff3b30' },
  bulky: { emoji: '🛋️', color: '#af52de' },
  other: { emoji: '🚛', color: '#8e8e93' },
};

export function WasteTile() {
  const state = useModule<WasteData>('waste');
  const d = state?.data;

  return (
    <Tile title="Müllabfuhr" icon="🚛" tint="var(--green)" state={state}>
      {d?.reminder && (
        <p class="waste-reminder" role="status">
          <span aria-hidden="true">{BINS[d.reminder.pickups[0].type].emoji}</span> {d.reminder.text}
        </p>
      )}
      {d && d.next.length === 0 && <p class="empty">Keine Abholtermine in den nächsten Wochen.</p>}
      {d && d.next.length > 0 && (
        <ul class="list">
          {d.next.map((p) => (
            <li>
              <div class={`list-row${p.days <= 1 ? ' waste-soon' : ''}`}>
                <span class="list-emoji waste-bin" style={{ background: `color-mix(in srgb, ${BINS[p.type].color} 22%, transparent)` }}>
                  {BINS[p.type].emoji}
                </span>
                <span class="list-main">
                  <span class="list-title">{p.label}</span>
                  <span class="list-sub">
                    {formatWeekdayShort(p.date)}, {formatDayMonth(p.date)}
                  </span>
                </span>
                <span class={`badge${p.days <= 1 ? ' badge-green' : ''}`}>{inDays(p.days)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Tile>
  );
}
