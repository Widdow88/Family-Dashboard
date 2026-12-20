import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eventsBetween } from '../server/core/ics.ts';
import { binType, buildWaste, resolveSource, splitBins } from '../server/modules/waste/index.ts';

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

describe('Kombinierte Abfuhrtermine', () => {
  it('teilt „Restmüll/Biotonne“ und „Papier/gelber Sack“ in einzelne Tonnen', () => {
    expect(splitBins('Restmüll/Biotonne')).toEqual(['Restmüll', 'Biotonne']);
    expect(splitBins('Papier/gelber Sack')).toEqual(['Papier', 'Gelber Sack']);
    expect(splitBins('Papier/Pappe')).toEqual(['Papier/Pappe']);
    expect(splitBins('Restmüll')).toEqual(['Restmüll']);
  });

  it('zeigt beide Tonnen mit eigenem Termin und im Vorabend-Hinweis', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:Restmüll/Biotonne',
      'DTSTART:20261228T060000',
      'DTEND:20261228T070000',
      'UID:a@test',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'SUMMARY:Papier/gelber Sack',
      'DTSTART:20270107T060000',
      'DTEND:20270107T070000',
      'UID:b@test',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const data = buildWaste(ics, 'Europe/Berlin', new Date('2026-12-27T15:00:00Z'));
    expect(data.next.map((p) => [p.type, p.label])).toEqual([
      ['rest', 'Restmüll'],
      ['bio', 'Biotonne'],
      ['paper', 'Papier'],
      ['yellow', 'Gelber Sack'],
    ]);
    expect(data.reminder?.text).toBe('Heute Abend rausstellen: Restmüll und Biotonne');
  });
});
