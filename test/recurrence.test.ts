import { describe, expect, it } from 'vitest';
import { expand, fromLocal, parseRRule, toLocal } from '../server/core/recurrence.ts';

const TZ = 'Europe/Berlin';
const at = (date: string, minutes = 0) => fromLocal({ date, minutes }, TZ);
const dates = (rule: string, start: string, from: string, to: string, minutes = 8 * 60, ex: string[] = []) =>
  expand({ date: start, minutes }, TZ, parseRRule(rule, TZ)!, at(from), at(to), 3600_000, new Set(ex)).map((o) => toLocal(o.start, TZ));

describe('Zeitzonen', () => {
  it('rechnet Wanduhrzeit in Berlin vor und nach der Zeitumstellung um', () => {
    expect(new Date(at('2026-12-20', 8 * 60)).toISOString()).toBe('2026-12-20T07:00:00.000Z');
    expect(new Date(at('2027-07-01', 8 * 60)).toISOString()).toBe('2027-07-01T06:00:00.000Z');
    expect(toLocal(Date.parse('2027-03-28T01:30:00Z'), TZ)).toEqual({ date: '2027-03-28', minutes: 3 * 60 + 30 });
  });
});

describe('Wiederholungen', () => {
  it('wöchentlich bleibt über die Zeitumstellung um 8 Uhr', () => {
    const r = dates('RRULE:FREQ=WEEKLY;BYDAY=MO', '2027-03-15', '2027-03-20', '2027-04-06');
    expect(r).toEqual([
      { date: '2027-03-22', minutes: 480 },
      { date: '2027-03-29', minutes: 480 },
      { date: '2027-04-05', minutes: 480 },
    ]);
  });

  it('kennt Intervall, mehrere Wochentage, COUNT und EXDATE', () => {
    expect(dates('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=5', '2026-12-01', '2026-12-01', '2027-02-01').map((d) => d.date)).toEqual([
      '2026-12-01',
      '2026-12-03',
      '2026-12-15',
      '2026-12-17',
      '2026-12-29',
    ]);
    expect(dates('FREQ=DAILY', '2026-12-20', '2026-12-20', '2026-12-24', 480, ['2026-12-22']).map((d) => d.date)).toEqual([
      '2026-12-20',
      '2026-12-21',
      '2026-12-23',
    ]);
  });

  it('monatlich „jeden 2. Mittwoch“, „letzter Freitag“ und Monatstag 31', () => {
    expect(dates('FREQ=MONTHLY;BYDAY=2WE', '2027-01-13', '2027-01-01', '2027-04-01').map((d) => d.date)).toEqual(['2027-01-13', '2027-02-10', '2027-03-10']);
    expect(dates('FREQ=MONTHLY;BYDAY=-1FR', '2027-01-29', '2027-01-01', '2027-03-31').map((d) => d.date)).toEqual(['2027-01-29', '2027-02-26', '2027-03-26']);
    // Monate ohne 31. werden übersprungen (wie in RFC 5545)
    expect(dates('FREQ=MONTHLY', '2027-01-31', '2027-01-01', '2027-05-01').map((d) => d.date)).toEqual(['2027-01-31', '2027-03-31']);
  });

  it('jährlich und mit UNTIL', () => {
    expect(dates('FREQ=YEARLY', '2020-12-24', '2026-01-01', '2028-12-31').map((d) => d.date)).toEqual(['2026-12-24', '2027-12-24', '2028-12-24']);
    expect(dates('FREQ=WEEKLY;UNTIL=20270111T070000Z', '2026-12-21', '2026-12-21', '2027-02-01').map((d) => d.date)).toEqual([
      '2026-12-21',
      '2026-12-28',
      '2027-01-04',
      '2027-01-11',
    ]);
  });
});
