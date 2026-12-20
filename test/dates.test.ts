import { describe, expect, it } from 'vitest';
import { daysBetween, isValidIsoDate, todayIn } from '../server/core/dates.ts';

describe('dates', () => {
  it('rechnet "heute" in der Zeitzone der Familie', () => {
    // 23:30 UTC am 20.12. ist in Berlin schon der 21.12.
    expect(todayIn('Europe/Berlin', new Date('2026-12-20T23:30:00Z'))).toBe('2026-12-21');
    expect(todayIn('UTC', new Date('2026-12-20T23:30:00Z'))).toBe('2026-12-20');
  });

  it('zählt Tage auch über die Zeitumstellung korrekt', () => {
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
    expect(daysBetween('2026-12-20', '2026-12-19')).toBe(-1);
  });

  it('erkennt ungültige Daten', () => {
    expect(isValidIsoDate('2027-02-29')).toBe(false);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
    expect(isValidIsoDate('20.12.2026')).toBe(false);
  });
});
