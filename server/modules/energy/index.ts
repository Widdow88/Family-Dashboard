import type { DashboardModule } from '../../core/module.ts';
import type { Db } from '../../db/database.ts';
import { todayIn } from '../../core/dates.ts';
import { EnergyCounter, type DayTotals } from './counter.ts';
import { fetchPowerFlow, type PowerSnapshot } from './fronius.ts';

export interface EnergyHint {
  icon: string;
  text: string;
}

export interface EnergyData {
  /** Livewerte: Erzeugung, Akku, Haus, Netz */
  now: PowerSnapshot;
  /** Kleine Tageszusammenfassung unter den Livewerten */
  today: {
    pvKwh: number;
    loadKwh: number;
    exportKwh: number;
    importKwh: number;
    /** Anteil des Verbrauchs, der nicht aus dem Netz kam (%) */
    autarky: number | null;
  };
  hint: EnergyHint | null;
}

const kwh = (wh: number) => Math.round(wh / 100) / 10;

export function summarize(t: DayTotals): EnergyData['today'] {
  return {
    pvKwh: kwh(t.pvWh),
    loadKwh: kwh(t.loadWh),
    exportKwh: kwh(t.exportWh),
    importKwh: kwh(t.importWh),
    autarky: t.loadWh > 50 ? Math.max(0, Math.min(100, Math.round((1 - t.importWh / t.loadWh) * 100))) : null,
  };
}

/** Kurzer Hinweis, wenn gerade viel Sonnenstrom übrig ist. */
export function energyHint(s: PowerSnapshot): EnergyHint | null {
  const surplus = s.pv - s.load;
  const batteryFull = !s.hasBattery || (s.soc !== null && s.soc >= 90);
  if (surplus >= 2000 && (batteryFull || s.grid < -1500)) {
    return { icon: '☀️', text: 'Viel Sonnenstrom übrig – guter Zeitpunkt für Wäsche oder Spülmaschine.' };
  }
  return null;
}

/** Ein Zähler pro Datenbank (merkt sich den letzten Messwert für die Hochrechnung). */
const counters = new WeakMap<Db, EnergyCounter>();

export const energyModule: DashboardModule<EnergyData> = {
  id: 'energy',
  title: 'Energie',
  intervalMs: 10_000,
  staleAfterMs: 60_000,
  isConfigured: (ctx) => (ctx.config.energy.froniusHost ? true : 'Wechselrichter fehlt: FRONIUS_HOST einstellen.'),
  load: async (ctx) => {
    let counter = counters.get(ctx.db);
    if (!counter) counters.set(ctx.db, (counter = new EnergyCounter(ctx.db)));
    const at = ctx.now();
    const date = todayIn(ctx.config.timeZone, at);
    let snapshot: PowerSnapshot;
    try {
      snapshot = await fetchPowerFlow(ctx.config.energy.froniusHost);
    } catch (err) {
      counter.reset();
      throw err;
    }
    counter.add(snapshot, at, date);
    return { now: snapshot, today: summarize(counter.totals(date)), hint: energyHint(snapshot) };
  },
};
