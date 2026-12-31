import { describe, expect, it } from 'vitest';
import { applianceText } from '../web/src/lib/appliances.ts';
import type { Appliance } from '../web/src/lib/types.ts';

const oven: Appliance = {
  id: 'o',
  name: 'Backofen',
  kind: 'oven',
  brand: 'BOSCH',
  state: 'run',
  program: 'Ober-/Unterhitze',
  finishAt: null,
  progress: null,
  temperature: 150,
  cavity: null,
  finishedAt: null,
  startedAt: '2026-12-31T12:00:00Z',
  alarmAt: null,
  door: 'closed',
};
const now = new Date('2026-12-31T12:23:00Z');

describe('Anzeige Backofen', () => {
  it('zählt ohne Dauer hoch', () => {
    expect(applianceText(oven, now)).toEqual({ status: '150 °C', detail: 'Ober-/Unterhitze · seit 23 Min.' });
  });
  it('zählt mit Dauer herunter und zeigt den Wecker', () => {
    const a = { ...oven, finishAt: '2026-12-31T13:35:00Z', alarmAt: '2026-12-31T12:28:00Z' };
    expect(applianceText(a, now)).toEqual({ status: '150 °C', detail: 'Ober-/Unterhitze · noch 1:12 h · ⏰ 5 Min.' });
  });
});
