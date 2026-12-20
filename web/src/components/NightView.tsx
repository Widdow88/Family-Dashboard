import { useModule, useNow } from '../lib/store.tsx';
import { formatFullDate, formatTime } from '../lib/format.ts';
import type { CalendarData, WasteData, WeatherData } from '../lib/types.ts';
import { weatherEmoji } from '../tiles/WeatherTile.tsx';

/**
 * Ruhige Nachtansicht fürs Wand-Tablet: schwarz, gedimmte große Uhr, nur das Nötigste für morgen.
 * Der Inhalt wandert jede Minute ein Stück, damit sich auf OLED-Displays nichts einbrennt.
 */
export function NightView({ onWake }: { onWake: () => void }) {
  const now = useNow(1000);
  const weather = useModule<WeatherData>('weather')?.data;
  const calendar = useModule<CalendarData>('calendar')?.data;
  const waste = useModule<WasteData>('waste')?.data;

  // Vor 12 Uhr interessiert der heutige Tag, danach der morgige
  const target = now.getHours() < 12 ? 0 : 1;
  const label = target === 0 ? 'Heute' : 'Morgen';
  const day = calendar?.days.find((d) => d.days === target);
  const forecast = weather?.daily[target];
  const events = day?.events.slice(0, 3) ?? [];

  const minute = Math.floor(now.getTime() / 60_000);
  const dx = ((minute * 7) % 41) - 20;
  const dy = ((minute * 11) % 31) - 15;

  return (
    <div class="night" role="button" tabIndex={0} aria-label="Nachtansicht – antippen zum Aufwecken" onClick={onWake} onKeyDown={onWake}>
      <div class="night-inner" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
        <div class="night-clock">{formatTime(now)}</div>
        <div class="night-date">{formatFullDate(now)}</div>
        <div class="night-lines">
          {(forecast || events.length > 0) && <p class="night-label">{label}</p>}
          {forecast && (
            <p>
              {weatherEmoji(forecast.icon)} {Math.round(forecast.min)}° / {Math.round(forecast.max)}°
              {forecast.precipitationProbability >= 40 && ` · ☔️ ${forecast.precipitationProbability} %`}
            </p>
          )}
          {events.map((e) => (
            <p>
              {e.start ?? 'ganztägig'} · {e.title}
            </p>
          ))}
          {waste?.reminder && <p>🗑️ {waste.reminder.text}</p>}
        </div>
      </div>
      <p class="night-hint">Antippen zum Aufwecken</p>
    </div>
  );
}
