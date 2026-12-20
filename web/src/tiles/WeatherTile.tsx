import { useModule } from '../lib/store.tsx';
import { formatWeekdayShort } from '../lib/format.ts';
import type { WeatherData, WeatherIcon } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';

const ICONS: Record<WeatherIcon, [day: string, night: string]> = {
  clear: ['☀️', '🌙'],
  partly: ['⛅️', '☁️'],
  cloudy: ['☁️', '☁️'],
  fog: ['🌫️', '🌫️'],
  drizzle: ['🌦️', '🌧️'],
  rain: ['🌧️', '🌧️'],
  showers: ['🌦️', '🌧️'],
  snow: ['🌨️', '🌨️'],
  thunder: ['⛈️', '⛈️'],
};

export const weatherEmoji = (icon: WeatherIcon, isDay = true) => ICONS[icon][isDay ? 0 : 1];

export function WeatherTile() {
  const state = useModule<WeatherData>('weather');
  const w = state?.data;
  const today = w?.daily[0];

  return (
    <Tile title={w?.location ? `Wetter · ${w.location}` : 'Wetter'} icon="🌤️" tint="var(--blue)" state={state}>
      {w && (
        <>
          <div class="weather-now">
            <span class="weather-icon">{weatherEmoji(w.current.icon, w.current.isDay)}</span>
            <div>
              <div class="big-number">{w.current.temperature}°</div>
              <div class="weather-text">{w.current.text}</div>
            </div>
            {today && (
              <div class="weather-range">
                <span>H: {today.max}°</span>
                <span>T: {today.min}°</span>
                <span class="muted small">gefühlt {w.current.apparentTemperature}°</span>
              </div>
            )}
          </div>

          <div class="hourly" role="list" aria-label="Nächste Stunden">
            {w.hourly.map((h, i) => (
              <div class="hour" role="listitem">
                <span class="small muted">{i === 0 ? 'Jetzt' : `${h.time.slice(11, 13)} Uhr`}</span>
                <span class="hour-icon">{weatherEmoji(h.icon, h.isDay)}</span>
                <span>{h.temperature}°</span>
                {h.precipitationProbability >= 30 && <span class="rain-chance">{h.precipitationProbability}%</span>}
              </div>
            ))}
          </div>

          <ul class="days">
            {w.daily.map((d, i) => (
              <li class="day">
                <span class="day-name">{i === 0 ? 'Heute' : formatWeekdayShort(d.date)}</span>
                <span class="day-icon" title={d.text}>
                  {weatherEmoji(d.icon)}
                </span>
                <span class="rain-chance">{d.precipitationProbability >= 30 ? `${d.precipitationProbability}%` : ''}</span>
                <span class="day-temps">
                  <span class="muted">{d.min}°</span> <span>{d.max}°</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Tile>
  );
}
