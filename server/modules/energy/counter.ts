import type { Db } from '../../db/database.ts';
import type { PowerSnapshot } from './fronius.ts';

/** Länger als das gilt als Lücke (z. B. Wechselrichter offline) und wird nicht hochgerechnet. */
const MAX_GAP_MS = 2 * 60_000;

export interface DayTotals {
  date: string;
  pvWh: number;
  loadWh: number;
  importWh: number;
  exportWh: number;
}

/**
 * Summiert die Livewerte zu Tages-Energiemengen (Wh). Funktioniert mit jedem Fronius-Modell,
 * auch wenn der Wechselrichter selbst keine Tageswerte liefert (z. B. Gen24).
 */
export class EnergyCounter {
  private db: Db;
  private last: { at: number; snapshot: PowerSnapshot } | null = null;

  constructor(db: Db) {
    this.db = db;
  }

  /** Neuen Messwert verbuchen; `date` ist der Kalendertag in Ortszeit (YYYY-MM-DD). */
  add(snapshot: PowerSnapshot, at: Date, date: string): void {
    const now = at.getTime();
    const previous = this.last;
    this.last = { at: now, snapshot };
    if (!previous) return;

    const dt = now - previous.at;
    if (dt <= 0 || dt > MAX_GAP_MS) return;

    // Mittelwert aus vorigem und aktuellem Wert (Trapez) × Zeit
    const hours = dt / 3_600_000;
    const avg = (a: number, b: number) => ((a + b) / 2) * hours;
    const p = previous.snapshot;
    const pos = (v: number) => Math.max(0, v);
    const neg = (v: number) => Math.max(0, -v);
    this.db
      .prepare(
        `INSERT INTO energy_days (date, pv_wh, load_wh, import_wh, export_wh, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(date) DO UPDATE SET
           pv_wh = pv_wh + excluded.pv_wh,
           load_wh = load_wh + excluded.load_wh,
           import_wh = import_wh + excluded.import_wh,
           export_wh = export_wh + excluded.export_wh,
           updated_at = excluded.updated_at`,
      )
      .run(
        date,
        avg(p.pv, snapshot.pv),
        avg(p.load, snapshot.load),
        avg(pos(p.grid), pos(snapshot.grid)),
        avg(neg(p.grid), neg(snapshot.grid)),
        at.toISOString(),
      );
  }

  /** Lücke erzwingen (z. B. nach einem Fehler), damit nichts über Ausfälle hochgerechnet wird. */
  reset(): void {
    this.last = null;
  }

  totals(date: string): DayTotals {
    const row = this.db.prepare('SELECT * FROM energy_days WHERE date = ?').get(date) as Record<string, number> | undefined;
    return { date, pvWh: row?.pv_wh ?? 0, loadWh: row?.load_wh ?? 0, importWh: row?.import_wh ?? 0, exportWh: row?.export_wh ?? 0 };
  }
}
