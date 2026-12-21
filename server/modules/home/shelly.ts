import { randomBytes } from 'node:crypto';
import { digestHeader, parseChallenge } from '../doorbell/twon.ts';

/**
 * Shelly im Heimnetz, ohne Cloud. Erkennt die Generation selbst:
 *  - Gen1 (Shelly 1, 2.5, Plug S …): REST, z. B. /status, /relay/0?turn=on, /roller/0?go=open; Anmeldung Basic
 *  - Gen2+ (Plus, Pro, Gen3/Gen4): RPC über GET, z. B. /rpc/Shelly.GetStatus, /rpc/Switch.Set?id=0&on=true;
 *    Anmeldung Digest (SHA-256, Benutzer immer „admin“)
 * Ohne Passwort in der Shelly-Weboberfläche braucht es keine Zugangsdaten.
 */

export type ShellyFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export interface ShellyInfo {
  gen: number;
  model: string;
  /** Name aus der Shelly-App, falls vergeben */
  name: string | null;
}

export interface ShellyStatus {
  switches: { id: number; on: boolean; power: number | null }[];
  covers: { id: number; state: CoverState; position: number | null }[];
  inputs: { id: number; on: boolean }[];
}

/** Zustand einer Leinwand/eines Rollladens */
export type CoverState = 'open' | 'closed' | 'opening' | 'closing' | 'stopped';

export type ShellyAction = { type: 'switch'; id: number; on: boolean } | { type: 'pulse'; id: number } | { type: 'cover'; id: number; go: 'open' | 'close' | 'stop' }
  | { type: 'position'; id: number; pos: number };

const TIMEOUT_MS = 4_000;

export class ShellyError extends Error {}

export class ShellyClient {
  private host: string;
  private user: string;
  private password: string;
  private fetchFn: ShellyFetch;
  private nc = 0;
  private info: ShellyInfo | null = null;

  constructor(host: string, auth: { user: string; password: string }, fetchFn?: ShellyFetch) {
    this.host = host.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    this.user = auth.user;
    this.password = auth.password;
    this.fetchFn = fetchFn ?? ((url, init) => fetch(url, init));
  }

  /** GET mit Anmeldung, falls der Shelly sie verlangt (Gen1 Basic, Gen2+ Digest). */
  private async get(path: string): Promise<unknown> {
    const url = `http://${this.host}${path}`;
    let res: Response;
    try {
      res = await this.fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status === 401) {
        if (!this.password) throw new ShellyError('Der Shelly verlangt ein Passwort: SHELLY_PASSWORD eintragen.');
        const ch = parseChallenge(res.headers.get('www-authenticate') ?? '');
        const headers: Record<string, string> =
          ch?.scheme === 'digest'
            ? { Authorization: digestHeader(ch.params, 'admin', this.password, path, ++this.nc, randomBytes(8).toString('hex')) }
            : { Authorization: `Basic ${Buffer.from(`${this.user || 'admin'}:${this.password}`).toString('base64')}` };
        res = await this.fetchFn(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.status === 401) throw new ShellyError('Anmeldung am Shelly fehlgeschlagen: SHELLY_USER/SHELLY_PASSWORD prüfen.');
      }
    } catch (err) {
      if (err instanceof ShellyError) throw err;
      throw new ShellyError(`Shelly ${this.host} ist nicht erreichbar.`);
    }
    if (!res.ok) throw new ShellyError(`Shelly ${this.host} antwortet mit HTTP ${res.status}.`);
    return res.json().catch(() => {
      throw new ShellyError(`Shelly ${this.host} antwortet unerwartet.`);
    });
  }

  /** /shelly braucht nie eine Anmeldung und verrät die Generation. */
  async identify(): Promise<ShellyInfo> {
    if (this.info) return this.info;
    const j = (await this.get('/shelly')) as Record<string, unknown>;
    const gen = typeof j.gen === 'number' ? j.gen : 1;
    this.info = {
      gen,
      // Gen2+: „app“ ist der lesbare Name (z. B. „Plus1“), „model“ die Bestellnummer
      model: String(gen >= 2 ? (j.app ? `Shelly ${j.app}` : (j.model ?? 'Shelly')) : (j.type ?? 'Shelly')),
      name: typeof j.name === 'string' && j.name ? j.name : null,
    };
    return this.info;
  }

  async status(): Promise<ShellyStatus> {
    const { gen } = await this.identify();
    return gen >= 2 ? parseGen2Status((await this.get('/rpc/Shelly.GetStatus')) as Record<string, unknown>) : parseGen1Status((await this.get('/status')) as Record<string, unknown>);
  }

  async run(action: ShellyAction): Promise<void> {
    const { gen } = await this.identify();
    await this.get(actionPath(gen, action));
  }
}

/** URL-Pfad einer Aktion je nach Generation. Impuls = 1 s an, danach schaltet der Shelly selbst aus (wie ein Taster). */
export function actionPath(gen: number, a: ShellyAction): string {
  if (gen >= 2) {
    if (a.type === 'switch') return `/rpc/Switch.Set?id=${a.id}&on=${a.on}`;
    if (a.type === 'pulse') return `/rpc/Switch.Set?id=${a.id}&on=true&toggle_after=1`;
    if (a.type === 'position') return `/rpc/Cover.GoToPosition?id=${a.id}&pos=${a.pos}`;
    return `/rpc/Cover.${a.go === 'open' ? 'Open' : a.go === 'close' ? 'Close' : 'Stop'}?id=${a.id}`;
  }
  if (a.type === 'switch') return `/relay/${a.id}?turn=${a.on ? 'on' : 'off'}`;
  if (a.type === 'pulse') return `/relay/${a.id}?turn=on&timer=1`;
  if (a.type === 'position') return `/roller/${a.id}?go=to_pos&roller_pos=${a.pos}`;
  return `/roller/${a.id}?go=${a.go}`;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Gen2+: Schlüssel wie „switch:0“, „cover:0“, „input:1“ */
export function parseGen2Status(j: Record<string, unknown>): ShellyStatus {
  const out: ShellyStatus = { switches: [], covers: [], inputs: [] };
  for (const [key, raw] of Object.entries(j)) {
    const m = /^(switch|cover|input):(\d+)$/.exec(key);
    if (!m || !raw || typeof raw !== 'object') continue;
    const v = raw as Record<string, unknown>;
    const id = Number(m[2]);
    if (m[1] === 'switch') out.switches.push({ id, on: v.output === true, power: num(v.apower) });
    else if (m[1] === 'cover') out.covers.push({ id, state: coverState(String(v.state ?? '')), position: num(v.current_pos) });
    // Eingänge im Modus „Schalter“ haben state true/false; im Modus „Taster“ null
    else if (typeof v.state === 'boolean') out.inputs.push({ id, on: v.state });
  }
  const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;
  out.switches.sort(byId);
  out.covers.sort(byId);
  out.inputs.sort(byId);
  return out;
}

/** Gen1: relays[], meters[], rollers[], inputs[] (im Rollladen-Modus gibt es statt Relais „rollers“) */
export function parseGen1Status(j: Record<string, unknown>): ShellyStatus {
  const arr = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  const meters = arr(j.meters);
  const rollers = arr(j.rollers);
  return {
    switches: rollers.length ? [] : arr(j.relays).map((r, id) => ({ id, on: r.ison === true, power: num(meters[id]?.power) })),
    covers: rollers.map((r, id) => {
      const state = String(r.state ?? '');
      const pos = num(r.current_pos);
      const moving = r.is_moving === true || state === 'open' || state === 'close' ? state : 'stop';
      return { id, state: gen1CoverState(moving, pos, String(r.last_direction ?? '')), position: pos };
    }),
    inputs: [...arr(j.inputs).map((i, id) => ({ id, on: i.input === 1 || i.input === true })), ...gen1AddonInputs(j.ext_switch)],
  };
}

/** Shelly 1/1PM mit Shelly Add-on (Gen1): Digitaleingang als ext_switch {"0": {input: 0|1}} → Kanal 100+ wie beim Plus Add-on */
function gen1AddonInputs(v: unknown): { id: number; on: boolean }[] {
  if (!v || typeof v !== 'object') return [];
  return Object.entries(v as Record<string, { input?: unknown }>)
    .filter(([k, x]) => /^\d+$/.test(k) && x && (x.input === 0 || x.input === 1 || typeof x.input === 'boolean'))
    .map(([k, x]) => ({ id: 100 + Number(k), on: x.input === 1 || x.input === true }));
}

function coverState(s: string): CoverState {
  if (s === 'open' || s === 'closed' || s === 'opening' || s === 'closing') return s;
  return 'stopped';
}

function gen1CoverState(state: string, pos: number | null, lastDirection: string): CoverState {
  if (state === 'open') return 'opening';
  if (state === 'close') return 'closing';
  if (pos === 100 || (pos === null && lastDirection === 'open')) return 'open';
  if (pos === 0 || (pos === null && lastDirection === 'close')) return 'closed';
  return 'stopped';
}
