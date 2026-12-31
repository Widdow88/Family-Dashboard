import type { Appliance } from './types.ts';
import { formatTime } from './format.ts';

/** „1:12 h“ bzw. „42 Min.“ */
export function remaining(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} Min.`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')} h`;
}

/** Hauptzeile und Zusatz, z. B. „noch 1:12 h“ / „Baumwolle 40° · fertig um 14:35“ */
export function applianceText(a: Appliance, now: Date): { status: string; detail: string | null } {
  const left = a.finishAt ? Date.parse(a.finishAt) - now.getTime() : null;
  const until = a.finishAt && left !== null && left > 0 ? `fertig um ${formatTime(new Date(a.finishAt))}` : null;
  const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ') || null;
  const alarmLeft = a.alarmAt ? Date.parse(a.alarmAt) - now.getTime() : null;
  const alarm = alarmLeft !== null && alarmLeft > 0 ? `⏰ ${remaining(alarmLeft)}` : null;
  const elapsed = a.startedAt ? now.getTime() - Date.parse(a.startedAt) : null;
  // Mit eingestellter Dauer rückwärts, sonst vorwärts zählen
  const clock = left !== null && left > 0 ? `noch ${remaining(left)}` : elapsed !== null && elapsed >= 0 ? `seit ${remaining(elapsed)}` : null;
  switch (a.state) {
    case 'off':
      return { status: 'Aus', detail: null };
    case 'ready':
      return { status: a.kind === 'hob' ? 'An' : 'Bereit', detail: join(a.kind === 'oven' && a.cavity ? `${a.cavity} °C` : null, alarm) };
    case 'delayed':
      return { status: 'Startet später', detail: join(a.program, until) };
    case 'pause':
      return { status: 'Pausiert', detail: join(a.program, left !== null && left > 0 ? `noch ${remaining(left)}` : null, alarm) };
    case 'run':
      if (a.kind === 'oven') {
        const temp = a.temperature ? `${a.temperature} °C` : 'Heizt';
        return {
          status: temp,
          detail: join(a.program, a.cavity && a.temperature && a.cavity < a.temperature - 5 ? `jetzt ${a.cavity} °C` : null, clock, alarm),
        };
      }
      if (a.kind === 'hob') return { status: 'An', detail: join(a.program, alarm) };
      return { status: left !== null && left > 0 ? `noch ${remaining(left)}` : 'Läuft', detail: join(a.program, until) };
    case 'finished': {
      const since = a.finishedAt ? Math.floor((now.getTime() - Date.parse(a.finishedAt)) / 60_000) : null;
      return {
        status: 'Fertig ✓',
        detail: join(
          a.program,
          since !== null ? (since < 1 ? 'gerade eben' : since < 120 ? `seit ${since} Min.` : `seit ${formatTime(new Date(a.finishedAt!))}`) : null,
        ),
      };
    }
    case 'error':
      return { status: 'Störung', detail: 'Bitte am Gerät nachsehen' };
    case 'action':
      return { status: 'Bitte nachsehen', detail: a.program };
  }
}
