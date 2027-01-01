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
  /**
   * Öffentliche Adresse für unterwegs (z. B. https://familie.duckdns.org über Nginx Proxy Manager).
   * Leer = nur im Heimnetz. Von außen gilt: kein Lesen ohne freigeschaltetes Gerät, keine PIN-Anmeldung.
   */
  publicUrl: string;
  /** Weitere Namen, unter denen das Dashboard im Heimnetz aufgerufen wird (ALLOWED_HOSTS, kommagetrennt) */
  allowedHosts: string[];
  notify: {
    /** ntfy-Server für Erinnerungen aufs Handy (Standard: öffentlicher Server ntfy.sh) */
    ntfyUrl: string;
  };
  weather: {
    latitude: number | null;
    longitude: number | null;
    locationName: string;
  };
  energy: {
    /** IP-Adresse oder Hostname des Fronius-Wechselrichters im Heimnetz. */
    froniusHost: string;
  };
  waste: {
    /** Link (https/webcal) oder Datei (relativ zum Datenordner) mit dem Abfuhrkalender */
    ics: string;
  };
  bring: {
    email: string;
    password: string;
    /** Name der Liste; leer = Standardliste des Kontos */
    list: string;
  };
  timetree: {
    email: string;
    password: string;
    /** Kalender-Namen, kommagetrennt; leer = alle aktiven Kalender */
    calendars: string;
  };
  photos: {
    /** Ordner mit Familienfotos (nur lesend eingebunden) */
    dir: string;
  };
  school: {
    /** Eltern-Zugang zu Schulmanager Online */
    email: string;
    password: string;
    /** Vorname(n) der Kinder, Komma-getrennt; leer = alle Kinder des Kontos */
    student: string;
    /** Nur für Konten mit mehreren Schulen */
    institutionId: number | null;
  };
  doorbell: {
    /** Adresse der 2N-Türsprechstelle, z. B. 192.168.178.60 (ohne Schema = https) */
    url: string;
    /** Benutzer der 2N-HTTP-API (Rechte: Kamera und System/Ereignisse überwachen) */
    user: string;
    password: string;
    /** Eigene Kamera für das Bild beim Klingeln (z. B. Reolink); leer = Kamera der Klingel */
    camera: {
      /** IP der Kamera (Reolink) oder vollständige Bild-Adresse anderer Marken */
      host: string;
      user: string;
      password: string;
    };
  };
  /** Shellys im Heimnetz (Seite „Zuhause“); nur nötig, wenn die Shellys mit Passwort geschützt sind */
  /** Tuya-Entwicklerkonto (iot.tuya.com) – nur, um die lokalen Geräteschlüssel einmalig zu holen */
  tuya: {
    accessId: string;
    accessSecret: string;
    /** Rechenzentrum: eu (Standard), weu, us, eus, cn, in */
    region: string;
  };
  /** Home Connect (Bosch/Siemens-Hausgeräte): Anwendung aus developer.home-connect.com, Device Flow */
  homeConnect: {
    clientId: string;
    clientSecret: string;
    /** Adresse der Schnittstelle (nur für Tests änderbar) */
    apiUrl: string;
  };
  shelly: {
    /** Benutzer für Gen1-Shellys (Gen2+ nutzen immer „admin“) */
    user: string;
    password: string;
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

/** „192.168.178.60“ → „https://192.168.178.60“; ein angegebenes http:// bleibt erhalten. */
/** „familie.duckdns.org“ → „https://familie.duckdns.org“ (ohne Schrägstrich am Ende); Unsinn → leer */
export function publicUrl(value: string): string {
  const v = value.trim().replace(/\/+$/, '');
  if (!v) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return url.origin;
  } catch {
    return '';
  }
}

export function doorbellUrl(host: string): string {
  const h = host.trim().replace(/\/+$/, '');
  if (!h) return '';
  return /^https?:\/\//i.test(h) ? h : `https://${h}`;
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
    publicUrl: publicUrl(env.PUBLIC_URL || ''),
    allowedHosts: (env.ALLOWED_HOSTS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase().replace(/:\d+$/, ''))
      .filter(Boolean),
    notify: {
      ntfyUrl: (env.NTFY_URL || 'https://ntfy.sh').trim().replace(/\/+$/, ''),
    },
    weather: {
      latitude: num(env.WEATHER_LAT),
      longitude: num(env.WEATHER_LON),
      locationName: env.WEATHER_LOCATION_NAME || '',
    },
    energy: {
      froniusHost: (env.FRONIUS_HOST || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    },
    waste: {
      ics: (env.WASTE_ICS_URL || '').trim(),
    },
    bring: {
      email: (env.BRING_EMAIL || '').trim(),
      password: env.BRING_PASSWORD || '',
      list: (env.BRING_LIST || '').trim(),
    },
    timetree: {
      email: (env.TIMETREE_EMAIL || '').trim(),
      password: env.TIMETREE_PASSWORD || '',
      calendars: (env.TIMETREE_CALENDARS || '').trim(),
    },
    photos: {
      dir: (env.PHOTOS_DIR || '/photos').trim(),
    },
    school: {
      email: (env.SCHULMANAGER_EMAIL || '').trim(),
      password: env.SCHULMANAGER_PASSWORD || '',
      student: (env.SCHULMANAGER_STUDENT || '').trim(),
      institutionId: num(env.SCHULMANAGER_INSTITUTION_ID),
    },
    doorbell: {
      url: doorbellUrl(env.DOORBELL_HOST || ''),
      user: (env.DOORBELL_USER || '').trim(),
      password: env.DOORBELL_PASSWORD || '',
      camera: {
        host: (env.DOORBELL_CAMERA_HOST || '').trim(),
        user: (env.DOORBELL_CAMERA_USER || '').trim(),
        password: env.DOORBELL_CAMERA_PASSWORD || '',
      },
    },
    tuya: {
      accessId: (env.TUYA_ACCESS_ID || '').trim(),
      accessSecret: (env.TUYA_ACCESS_SECRET || '').trim(),
      region: (env.TUYA_REGION || 'eu').trim(),
    },
    homeConnect: {
      clientId: (env.HOMECONNECT_CLIENT_ID || '').trim(),
      clientSecret: (env.HOMECONNECT_CLIENT_SECRET || '').trim(),
      apiUrl: (env.HOMECONNECT_API_URL || 'https://api.home-connect.com').trim().replace(/\/+$/, ''),
    },
    shelly: {
      user: (env.SHELLY_USER || 'admin').trim(),
      password: env.SHELLY_PASSWORD || '',
    },
    puid: num(env.PUID),
    pgid: num(env.PGID),
  };
}
