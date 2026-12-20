import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DashboardModule } from '../../core/module.ts';
import { dayNumber, todayIn } from '../../core/dates.ts';

export type QuoteType = 'witz' | 'spruch' | 'motto';

export interface Quote {
  type: QuoteType;
  text: string;
}

export interface QuoteData {
  date: string;
  quote: Quote;
}

const BUILT_IN = new URL('./quotes.json', import.meta.url);

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/**
 * Wählt den Spruch für ein Datum. Jeder Tag bekommt einen festen Spruch, und es
 * wiederholt sich erst etwas, wenn alle Sprüche einmal dran waren (Permutation per Schrittweite).
 */
export function pickQuote(quotes: Quote[], isoDate: string): Quote {
  const n = quotes.length;
  if (n === 0) throw new Error('Keine Sprüche vorhanden.');
  let step = Math.max(1, Math.round(n * 0.618));
  while (gcd(step, n) !== 1) step++;
  const index = (((dayNumber(isoDate) * step) % n) + n) % n;
  return quotes[index];
}

export function loadQuotes(dataDir: string): Quote[] {
  // Eigene Sprüche: /data/quotes.json (gleiches Format) ersetzt die mitgelieferte Liste.
  const custom = join(dataDir, 'quotes.json');
  const source = existsSync(custom) ? custom : BUILT_IN;
  const parsed = JSON.parse(readFileSync(source, 'utf8')) as unknown;
  if (!Array.isArray(parsed)) throw new Error('quotes.json muss eine Liste sein.');
  return parsed.filter(
    (q): q is Quote =>
      typeof q === 'object' && q !== null && typeof q.text === 'string' && ['witz', 'spruch', 'motto'].includes(q.type),
  );
}

export const quoteModule: DashboardModule<QuoteData> = {
  id: 'quote',
  title: 'Spruch des Tages',
  intervalMs: 10 * 60_000,
  staleAfterMs: Number.POSITIVE_INFINITY,
  load: (ctx) => {
    const date = todayIn(ctx.config.timeZone, ctx.now());
    return { date, quote: pickQuote(loadQuotes(ctx.config.dataDir), date) };
  },
};
