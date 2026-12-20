import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eventsBetween } from '../server/core/ics.ts';
import { binType, buildWaste, resolveSource } from '../server/modules/waste/index.ts';

const ics = readFileSync(new URL('./fixtures/abfall.ics', import.meta.url), 'utf8');
const TZ = 'Europe/Berlin';

describe('ICS-Leser', () => {
  it('liest ganztägige, wiederkehrende und zeitgenaue Termine', () => {
    const events = eventsBetween(ics, TZ, '2026-12-20', '2027-01-10');
    expect(events.map((e) => `${e.date} ${e.summary}`)).toEqual([
      '2026-12-21 Papiertonne',
      '2026-12-22 Restmüll',
      '2027-01-05 Restmüll',
      '2027-01-08 Gelber Sack',
    ]);
    // Bio alle 2 Wochen dienstags ab 1.12.: 15.12., (29.12. entfällt), 12.1.
    expect(eventsBetween(ics, TZ, '2026-12-01', '2027-01-12').filter((e) => e.summary === 'Biotonne').map((e) => e.date)).toEqual([
      '2026-12-01',
      '2026-12-15',
      '2027-01-12',
    ]);
    expect(events[0].description).toBe('Bitte bis 6 Uhr bereitstellen, danke');
  });
});

describe('Müllabfuhr', () => {
  it('ordnet Tonnen zu', () => {
    expect(['Restmüll', 'Biotonne', 'Altpapier', 'Gelber Sack', 'Wertstofftonne', 'Glascontainer', 'Christbaumabholung', 'Problemmüll', 'Sperrmüll', 'Kehrmaschine'].map(binType)).toEqual([
      'rest',
      'bio',
      'paper',
      'yellow',
      'yellow',
      'glass',
      'green',
      'hazard',
      'bulky',
      'other',
    ]);
  });

  it('zeigt die nächste Abholung je Tonne und erinnert am Vorabend', () => {
    const afternoon = buildWaste(ics, TZ, new Date('2026-12-20T15:00:00+01:00'));
    expect(afternoon.next.map((p) => `${p.label} ${p.days}`)).toEqual(['Papiertonne 1', 'Restmüll 2', 'Gelber Sack 19', 'Biotonne 23']);
    expect(afternoon.reminder?.text).toBe('Heute Abend rausstellen: Papiertonne');

    const morning = buildWaste(ics, TZ, new Date('2026-12-20T08:00:00+01:00'));
    expect(morning.reminder).toBeNull();

    const pickupDay = buildWaste(ics, TZ, new Date('2026-12-21T06:30:00+01:00'));
    expect(pickupDay.reminder?.text).toBe('Heute wird abgeholt: Papiertonne');
  });

  it('versteht Links und Dateien im Datenordner', () => {
    expect(resolveSource('webcal://example.org/abfall.ics', '/data')).toEqual({ url: 'https://example.org/abfall.ics' });
    expect(resolveSource('abfall.ics', '/data')).toEqual({ path: '/data/abfall.ics' });
  });
});
