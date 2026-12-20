import { useModule } from '../lib/store.tsx';
import type { QuoteData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';

const LABELS = { witz: 'Witz des Tages', spruch: 'Spruch des Tages', motto: 'Familienmotto des Tages' } as const;
const ICONS = { witz: '😄', spruch: '💬', motto: '💛' } as const;

export function QuoteTile() {
  const state = useModule<QuoteData>('quote');
  const q = state?.data?.quote;
  return (
    <Tile title={q ? LABELS[q.type] : 'Spruch des Tages'} icon={q ? ICONS[q.type] : '💬'} tint="var(--purple)" state={state}>
      {q && <blockquote class="quote">{q.text}</blockquote>}
    </Tile>
  );
}
