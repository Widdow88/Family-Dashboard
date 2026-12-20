import { describe, expect, it } from 'vitest';
import { buildCountdowns } from '../server/modules/countdowns/index.ts';

const row = (id: number, title: string, date: string) => ({
  id, title, date, emoji: null, created_at: 'x', created_by: null, updated_at: 'x', updated_by: null,
});

describe('Countdowns', () => {
  it('trennt kommende und vergangene Termine', () => {
    const data = buildCountdowns(
      [row(1, 'Urlaub', '2027-07-20'), row(2, 'Weihnachten', '2026-12-24'), row(3, 'Heute', '2026-12-20'), row(4, 'Vorbei', '2026-12-01')],
      '2026-12-20',
    );
    expect(data.upcoming.map((c) => [c.title, c.daysLeft])).toEqual([
      ['Heute', 0],
      ['Weihnachten', 4],
      ['Urlaub', 212],
    ]);
    expect(data.past.map((c) => c.title)).toEqual(['Vorbei']);
  });
});
