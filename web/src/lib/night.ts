import { useEffect, useState } from 'preact/hooks';

/** Nachtmodus pro Gerät (z. B. nur das Wand-Tablet), gespeichert im Browser. */
export interface NightSettings {
  enabled: boolean;
  /** „HH:MM“ */
  from: string;
  to: string;
}

const KEY = 'night';
export const NIGHT_DEFAULTS: NightSettings = { enabled: false, from: '22:00', to: '06:30' };
/** Nach Antippen bleibt das normale Dashboard so lange sichtbar */
export const WAKE_MS = 2 * 60_000;

export function loadNight(): NightSettings {
  try {
    return { ...NIGHT_DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return NIGHT_DEFAULTS;
  }
}

export function saveNight(s: NightSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
  window.dispatchEvent(new Event('night-settings'));
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** Liegt die Uhrzeit im Nachtfenster? Fenster über Mitternacht (22:00–06:30) werden unterstützt. */
export function isNightTime(s: NightSettings, date: Date): boolean {
  if (!s.enabled) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  const from = minutes(s.from);
  const to = minutes(s.to);
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export function useNightSettings(): NightSettings {
  const [settings, setSettings] = useState(loadNight);
  useEffect(() => {
    const update = () => setSettings(loadNight());
    window.addEventListener('night-settings', update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener('night-settings', update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return settings;
}
