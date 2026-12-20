import { describe, expect, it } from 'vitest';
import { loadQuotes, pickQuote } from '../server/modules/quote/index.ts';
import { formatIsoDate } from '../server/core/dates.ts';

describe('Spruch des Tages', () => {
  const quotes = loadQuotes('/nonexistent-test-dir');

  it('hat eine mitgelieferte Liste ohne Dopplungen', () => {
    expect(quotes.length).toBeGreaterThanOrEqual(30);
    expect(new Set(quotes.map((q) => q.text)).size).toBe(quotes.length);
  });

  it('liefert pro Tag immer denselben Spruch', () => {
    expect(pickQuote(quotes, '2026-12-20')).toEqual(pickQuote(quotes, '2026-12-20'));
  });

  it('wiederholt sich erst, wenn alle Sprüche dran waren', () => {
    const seen = new Set<string>();
    for (let i = 0; i < quotes.length; i++) {
      const d = new Date(Date.UTC(2027, 0, 1 + i));
      seen.add(pickQuote(quotes, formatIsoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())).text);
    }
    expect(seen.size).toBe(quotes.length);
  });
});
