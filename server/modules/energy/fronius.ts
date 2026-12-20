/**
 * Fronius Solar API v1 (lokal im Heimnetz, ohne Anmeldung).
 * GET http://<wechselrichter>/solar_api/v1/GetPowerFlowRealtimeData.fcgi
 *
 * Vorzeichen laut Fronius:
 *  - P_Grid  > 0 Bezug aus dem Netz,   < 0 Einspeisung
 *  - P_Akku  > 0 Akku entlädt,          < 0 Akku lädt
 *  - P_Load  < 0 Verbrauch im Haus (als negative Zahl)
 *  - P_PV    Erzeugung (null, wenn der Wechselrichter nachts schläft)
 */

export interface PowerSnapshot {
  /** PV-Erzeugung in W (≥ 0) */
  pv: number;
  /** Hausverbrauch in W (≥ 0), inkl. Wärmepumpe bei Kaskadenschaltung */
  load: number;
  /** Netz in W: > 0 Bezug, < 0 Einspeisung */
  grid: number;
  /** Akku in W: > 0 entlädt, < 0 lädt; 0 ohne Akku */
  battery: number;
  /** Akku-Ladestand in %, null ohne Akku */
  soc: number | null;
  hasBattery: boolean;
}

interface PowerFlowResponse {
  Body?: {
    Data?: {
      Site?: Record<string, unknown>;
      Inverters?: Record<string, Record<string, unknown>>;
    };
  };
  Head?: { Status?: { Code?: number; Reason?: string } };
}

const n = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function parsePowerFlow(json: PowerFlowResponse): PowerSnapshot {
  const code = json.Head?.Status?.Code;
  if (code !== undefined && code !== 0) throw new Error(`Fronius meldet Status ${code}`);
  const site = json.Body?.Data?.Site;
  if (!site) throw new Error('Unerwartete Antwort vom Wechselrichter');

  const inverters = Object.values(json.Body?.Data?.Inverters ?? {});
  const socs = inverters.map((inv) => n(inv.SOC)).filter((v): v is number => v !== null);
  const akku = n(site.P_Akku);

  const pv = Math.max(0, n(site.P_PV) ?? 0);
  const grid = n(site.P_Grid) ?? 0;
  const battery = akku ?? 0;
  // P_Load fehlt bei manchen Geräten ohne Smartmeter – dann aus der Bilanz rechnen.
  const loadRaw = n(site.P_Load);
  const load = Math.max(0, loadRaw !== null ? -loadRaw : pv + grid + battery);

  return {
    pv,
    load,
    grid,
    battery,
    soc: socs.length ? Math.round((socs.reduce((a, b) => a + b, 0) / socs.length) * 10) / 10 : null,
    hasBattery: akku !== null || socs.length > 0,
  };
}

export async function fetchPowerFlow(host: string): Promise<PowerSnapshot> {
  const res = await fetch(`http://${host}/solar_api/v1/GetPowerFlowRealtimeData.fcgi`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`Wechselrichter antwortet mit HTTP ${res.status}`);
  return parsePowerFlow((await res.json()) as PowerFlowResponse);
}
