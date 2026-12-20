import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  timeZone: string;
  /** Module, die per DISABLED_MODULES abgeschaltet wurden. */
  disabledModules: Set<string>;
  sessionDays: number;
  weather: {
    latitude: number | null;
    longitude: number | null;
    locationName: string;
  };
  energy: {
    /** IP-Adresse oder Hostname des Fronius-Wechselrichters im Heimnetz. */
    froniusHost: string;
  };
  /** Für Unraid: Rechte, auf die der Prozess wechselt, wenn er als root startet. */
  puid: number | null;
  pgid: number | null;
}

/**
 * Liest eine einfache .env-Datei (KEY=VALUE, # Kommentare, optionale Anführungszeichen).
 * Bereits gesetzte Umgebungsvariablen haben Vorrang (z. B. aus dem Unraid-Template).
 */
export function loadEnvFile(path: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!existsSync(path)) return;
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}

function num(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = env.DATA_DIR || './data';
  loadEnvFile(join(dataDir, '.env'), env);
  loadEnvFile('.env', env);

  return {
    port: num(env.PORT) ?? 8080,
    host: env.HOST || '0.0.0.0',
    dataDir,
    timeZone: env.TZ || 'Europe/Berlin',
    disabledModules: new Set(
      (env.DISABLED_MODULES || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
    sessionDays: num(env.SESSION_DAYS) ?? 90,
    weather: {
      latitude: num(env.WEATHER_LAT),
      longitude: num(env.WEATHER_LON),
      locationName: env.WEATHER_LOCATION_NAME || '',
    },
    energy: {
      froniusHost: (env.FRONIUS_HOST || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    },
    puid: num(env.PUID),
    pgid: num(env.PGID),
  };
}
