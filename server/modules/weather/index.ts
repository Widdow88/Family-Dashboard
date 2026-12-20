import type { DashboardModule } from '../../core/module.ts';

export type WeatherIcon = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'showers' | 'snow' | 'thunder';

export interface WeatherData {
  location: string;
  current: {
    time: string;
    temperature: number;
    apparentTemperature: number;
    humidity: number;
    windSpeed: number;
    code: number;
    text: string;
    icon: WeatherIcon;
    isDay: boolean;
  };
  hourly: { time: string; temperature: number; precipitationProbability: number; icon: WeatherIcon; isDay: boolean }[];
  daily: {
    date: string;
    min: number;
    max: number;
    precipitationProbability: number;
    code: number;
    text: string;
    icon: WeatherIcon;
    sunrise: string;
    sunset: string;
  }[];
}

/** WMO-Wettercodes (Open-Meteo) → deutscher Text + Symbol. */
export function describeWeather(code: number): { text: string; icon: WeatherIcon } {
  if (code === 0) return { text: 'Klar', icon: 'clear' };
  if (code === 1) return { text: 'Überwiegend klar', icon: 'partly' };
  if (code === 2) return { text: 'Teilweise bewölkt', icon: 'partly' };
  if (code === 3) return { text: 'Bedeckt', icon: 'cloudy' };
  if (code === 45 || code === 48) return { text: 'Nebel', icon: 'fog' };
  if (code >= 51 && code <= 57) return { text: 'Nieselregen', icon: 'drizzle' };
  if (code === 61) return { text: 'Leichter Regen', icon: 'rain' };
  if (code === 63) return { text: 'Regen', icon: 'rain' };
  if (code === 65) return { text: 'Starker Regen', icon: 'rain' };
  if (code === 66 || code === 67) return { text: 'Gefrierender Regen', icon: 'rain' };
  if (code === 71 || code === 73) return { text: 'Schneefall', icon: 'snow' };
  if (code === 75) return { text: 'Starker Schneefall', icon: 'snow' };
  if (code === 77) return { text: 'Schneegriesel', icon: 'snow' };
  if (code >= 80 && code <= 82) return { text: 'Regenschauer', icon: 'showers' };
  if (code === 85 || code === 86) return { text: 'Schneeschauer', icon: 'snow' };
  if (code >= 95) return { text: 'Gewitter', icon: 'thunder' };
  return { text: 'Unbekannt', icon: 'cloudy' };
}

interface OpenMeteoResponse {
  current: Record<string, number | string>;
  hourly: Record<string, (number | string)[]>;
  daily: Record<string, (number | string)[]>;
}

const round = (n: unknown) => Math.round(Number(n));

/** Wandelt die Open-Meteo-Antwort in das Kachel-Format um. */
export function mapOpenMeteo(json: OpenMeteoResponse, location: string, hours = 12): WeatherData {
  const c = json.current;
  const currentCode = Number(c.weather_code);
  const currentHour = String(c.time).slice(0, 13); // "YYYY-MM-DDTHH"
  const times = json.hourly.time.map(String);
  const start = Math.max(0, times.findIndex((t) => t.slice(0, 13) >= currentHour));

  const hourly = times.slice(start, start + hours).map((time, i) => {
    const idx = start + i;
    return {
      time,
      temperature: round(json.hourly.temperature_2m[idx]),
      precipitationProbability: round(json.hourly.precipitation_probability[idx] ?? 0),
      icon: describeWeather(Number(json.hourly.weather_code[idx])).icon,
      isDay: Number(json.hourly.is_day?.[idx] ?? 1) === 1,
    };
  });

  const daily = json.daily.time.map((date, i) => {
    const code = Number(json.daily.weather_code[i]);
    return {
      date: String(date),
      min: round(json.daily.temperature_2m_min[i]),
      max: round(json.daily.temperature_2m_max[i]),
      precipitationProbability: round(json.daily.precipitation_probability_max[i] ?? 0),
      code,
      ...describeWeather(code),
      sunrise: String(json.daily.sunrise[i]),
      sunset: String(json.daily.sunset[i]),
    };
  });

  return {
    location,
    current: {
      time: String(c.time),
      temperature: round(c.temperature_2m),
      apparentTemperature: round(c.apparent_temperature),
      humidity: round(c.relative_humidity_2m),
      windSpeed: round(c.wind_speed_10m),
      code: currentCode,
      ...describeWeather(currentCode),
      isDay: Number(c.is_day) === 1,
    },
    hourly,
    daily,
  };
}

export const weatherModule: DashboardModule<WeatherData> = {
  id: 'weather',
  title: 'Wetter',
  intervalMs: 15 * 60_000,
  isConfigured: (ctx) =>
    ctx.config.weather.latitude !== null && ctx.config.weather.longitude !== null
      ? true
      : 'Standort fehlt: WEATHER_LAT und WEATHER_LON einstellen.',
  load: async (ctx) => {
    const { latitude, longitude, locationName } = ctx.config.weather;
    const params = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      timezone: ctx.config.timeZone,
      forecast_days: '5',
      wind_speed_unit: 'kmh',
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day',
      hourly: 'temperature_2m,precipitation_probability,weather_code,is_day',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    });
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Open-Meteo antwortet mit HTTP ${res.status}`);
    return mapOpenMeteo((await res.json()) as OpenMeteoResponse, locationName);
  },
};
