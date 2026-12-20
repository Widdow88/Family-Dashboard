import { describe, expect, it } from 'vitest';
import { buildBirthdays, nextBirthday } from '../server/modules/birthdays/index.ts';

const row = (id: number, name: string, month: number, day: number, year: number | null) => ({
  id, name, month, day, year, note: null,
  created_at: 'x', created_by: null, updated_at: 'x', updated_by: null,
});

describe('Geburtstage', () => {
  it('findet den nächsten Geburtstag, auch über den Jahreswechsel', () => {
    expect(nextBirthday(12, 24, '2026-12-20')).toBe('2026-12-24');
    expect(nextBirthday(1, 5, '2026-12-20')).toBe('2027-01-05');
    expect(nextBirthday(12, 20, '2026-12-20')).toBe('2026-12-20');
  });

  it('feiert den 29. Februar in Nicht-Schaltjahren am 28. Februar', () => {
    expect(nextBirthday(2, 29, '2027-01-01')).toBe('2027-02-28');
    expect(nextBirthday(2, 29, '2027-03-01')).toBe('2028-02-29');
  });

  it('sortiert nach Nähe und berechnet das neue Alter', () => {
    const data = buildBirthdays([row(1, 'Oma', 3, 1, 1950), row(2, 'Lena', 12, 22, 2018), row(3, 'Onkel', 6, 1, null)], '2026-12-20');
    expect(data.birthdays.map((b) => b.name)).toEqual(['Lena', 'Oma', 'Onkel']);
    expect(data.birthdays[0]).toMatchObject({ daysUntil: 2, turns: 8 });
    expect(data.birthdays[1].turns).toBe(77);
    expect(data.birthdays[2].turns).toBeNull();
  });
});
