import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { ModuleError, type DashboardModule, type ModuleContext } from '../../core/module.ts';
import { daysBetween, todayIn } from '../../core/dates.ts';
import { eventsBetween } from '../../core/ics.ts';
import { addDaysIso, toLocal } from '../../core/recurrence.ts';

export type BinType = 'rest' | 'bio' | 'paper' | 'yellow' | 'glass' | 'green' | 'hazard' | 'bulky' | 'other';

export interface Pickup {
  date: string;
  /** 0 = heute */
  days: number;
  type: BinType;
  label: string;
}

export interface WasteData {
  /** Nächste Abholung je Tonne, nach Datum */
  next: Pickup[];
  /** Hinweis zum Rausstellen (Vorabend) bzw. „heute wird abgeholt“ */
  reminder: { text: string; pickups: Pickup[] } | null;
}

const TYPES: [RegExp, BinType][] = [
  [/rest|grau|schwarz/i, 'rest'],
  [/bio|braun|kompost/i, 'bio'],
  [/papier|pappe|blau|karton/i, 'paper'],
  [/gelb|wertstoff|verpackung|lvp|plastik/i, 'yellow'],
  [/glas/i, 'glass'],
  [/grün|gruen|garten|baum|christ/i, 'green'],
  [/problem|schadstoff|sonder|giftmobil/i, 'hazard'],
  [/sperr/i, 'bulky'],
];

export function binType(summary: string): BinType {
  return TYPES.find(([re]) => re.test(summary))?.[1] ?? 'other';
}

/**
 * Kombinierte Termine wie „Restmüll/Biotonne“ oder „Papier/gelber Sack“ (Landkreis Nürnberger Land)
 * in einzelne Tonnen aufteilen. Nur wenn jeder Teil eine andere bekannte Tonne ist –
 * „Papier/Pappe“ bleibt also eine Abholung.
 */
export function splitBins(label: string): string[] {
  const parts = label.split(/\s*(?:\/|\+|,|&|\bund\b)\s*/).filter(Boolean);
  if (parts.length < 2) return [label];
  const types = parts.map(binType);
  if (types.includes('other') || new Set(types).size !== types.length) return [label];
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1));
}

/** Wie weit vorausgeschaut wird (manche Tonnen kommen nur alle 4 Wochen). */
const LOOKAHEAD_DAYS = 70;
/** Ab dieser Uhrzeit am Vortag erscheint „heute Abend rausstellen“. */
const EVENING_HOUR = 12;
/** Bis zu dieser Uhrzeit am Abholtag erscheint „heute wird abgeholt“. */
const MORNING_HOUR = 9;

const listNames = (pickups: Pickup[]) => {
  const names = pickups.map((p) => p.label);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} und ${names[names.length - 1]}` : names[0];
};

export function buildWaste(icsText: string, timeZone: string, now: Date): WasteData {
  const today = todayIn(timeZone, now);
  const hour = Math.floor(toLocal(now.getTime(), timeZone).minutes / 60);
  const events = eventsBetween(icsText, timeZone, today, addDaysIso(today, LOOKAHEAD_DAYS));

  const pickups: Pickup[] = [];
  const seen = new Set<string>();
  for (const e of events) {
    const label = e.summary.replace(/\s+/g, ' ').trim() || 'Abholung';
    for (const part of splitBins(label)) {
      const key = `${e.date}|${part}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pickups.push({ date: e.date, days: daysBetween(today, e.date), type: binType(part), label: part });
    }
  }

  // Nächster Termin je Tonne (Typ + Bezeichnung, damit z. B. „Papier“ und „Papier (Verein)“ getrennt bleiben)
  const next: Pickup[] = [];
  const nextKeys = new Set<string>();
  for (const p of pickups) {
    const key = p.type === 'other' ? p.label : p.type;
    if (nextKeys.has(key)) continue;
    nextKeys.add(key);
    next.push(p);
  }

  const tomorrow = pickups.filter((p) => p.days === 1);
  const todays = pickups.filter((p) => p.days === 0);
  let reminder: WasteData['reminder'] = null;
  if (tomorrow.length && hour >= EVENING_HOUR) reminder = { text: `Heute Abend rausstellen: ${listNames(tomorrow)}`, pickups: tomorrow };
  else if (todays.length && hour < MORNING_HOUR) reminder = { text: `Heute wird abgeholt: ${listNames(todays)}`, pickups: todays };

  return { next, reminder };
}

/** ICS-Text wird für 12 Stunden zwischengespeichert; bei Fehlern bleibt der alte Stand. */
const ICS_CACHE_MS = 12 * 60 * 60_000;
let cache: { source: string; text: string; at: number } | null = null;

export function resolveSource(source: string, dataDir: string): { url: string } | { path: string } {
  const s = source.trim();
  if (/^webcals?:\/\//i.test(s)) return { url: s.replace(/^webcals?:/i, 'https:') };
  if (/^https?:\/\//i.test(s)) return { url: s };
  return { path: isAbsolute(s) ? s : join(dataDir, s) };
}

async function loadIcs(ctx: ModuleContext): Promise<string> {
  const source = ctx.config.waste.ics;
  const now = ctx.now().getTime();
  if (cache && cache.source === source && now - cache.at < ICS_CACHE_MS) return cache.text;
  const target = resolveSource(source, ctx.config.dataDir);
  try {
    let text: string;
    if ('url' in target) {
      const res = await fetch(target.url, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'text/calendar, */*' } });
      if (!res.ok) throw new ModuleError(`Abfuhrkalender nicht abrufbar (HTTP ${res.status}).`);
      text = await res.text();
    } else {
      text = await readFile(target.path, 'utf8');
    }
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new ModuleError('Die Abfuhrkalender-Datei ist kein ICS-Kalender.');
    cache = { source, text, at: now };
    return text;
  } catch (err) {
    if (cache && cache.source === source) return cache.text;
    if (err instanceof ModuleError) throw err;
    throw new ModuleError('url' in target ? 'Abfuhrkalender nicht erreichbar.' : 'Abfuhrkalender-Datei nicht gefunden.');
  }
}

export const wasteModule: DashboardModule<WasteData> = {
  id: 'waste',
  title: 'Müllabfuhr',
  // Ansicht alle 15 min neu (Vorabend-Hinweis), die Datei selbst nur alle 12 h
  intervalMs: 15 * 60_000,
  staleAfterMs: 2 * ICS_CACHE_MS,
  isConfigured: (ctx) => (ctx.config.waste.ics ? true : 'Abfuhrkalender fehlt: WASTE_ICS_URL einstellen (Link oder Datei im Datenordner).'),
  load: async (ctx) => buildWaste(await loadIcs(ctx), ctx.config.timeZone, ctx.now()),
};
