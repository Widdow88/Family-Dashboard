import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeWeather, mapOpenMeteo } from '../server/modules/weather/index.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/open-meteo.json', import.meta.url), 'utf8'));

describe('Wetter (Open-Meteo)', () => {
  it('übersetzt Wettercodes', () => {
    expect(describeWeather(0)).toEqual({ text: 'Klar', icon: 'clear' });
    expect(describeWeather(63).icon).toBe('rain');
    expect(describeWeather(95).text).toBe('Gewitter');
  });

  it('bereitet aktuelle Werte, Stunden und Tage auf', () => {
    const data = mapOpenMeteo(fixture, 'Zuhause');
    expect(data.current).toMatchObject({ temperature: 5, apparentTemperature: 1, text: 'Bedeckt', isDay: true });
    expect(data.hourly).toHaveLength(12);
    expect(data.hourly[0].time).toBe('2026-12-20T14:00');
    expect(data.daily).toHaveLength(5);
    expect(data.daily[1]).toMatchObject({ date: '2026-12-21', min: 2, max: 6, text: 'Leichter Regen', precipitationProbability: 85 });
  });
});
