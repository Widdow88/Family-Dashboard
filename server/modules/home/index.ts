import type { FastifyInstance } from 'fastify';
import type { DashboardModule, ModuleContext } from '../../core/module.ts';
import { HttpError, badRequest, noContent, notFound, parseId, requireAdmin, requireUser } from '../../core/http.ts';
import { toLocal } from '../../core/recurrence.ts';
import { ShellyClient, ShellyError, type CoverState, type ShellyAction, type ShellyFetch, type ShellyStatus } from './shelly.ts';
import { TuyaError, tuyaDetect, tuyaFind, tuyaPower, tuyaSet, tuyaStatus, tuyaSwitches, type TuyaVersion } from './tuya.ts';
import { TuyaCloud, TuyaCloudError, type CloudFetch, type TuyaCloudDevice } from './tuyacloud.ts';

/**
 * Seite „Zuhause“: Garagentor, Leinwand und Schalter/Steckdosen über Shellys im Heimnetz,
 * Steckdosen auch von Tuya (lokal, Schlüssel einmalig aus dem Tuya-Entwicklerkonto).
 * Die Geräte pflegen Admins im Dashboard (Tabelle home_devices), Zugangsdaten nur SHELLY_USER/SHELLY_PASSWORD.
 * Garagentor optional mit „abends schließen“: zur eingestellten Uhrzeit prüfen und, wenn offen, schließen.
 */

export type DeviceKind = 'switch' | 'cover' | 'garage';

export interface HomeDevice {
  id: number;
  name: string;
  kind: DeviceKind;
  /** Shelly oder Tuya (nur Schalter) */
  driver: 'shelly' | 'tuya';
  /** Tuya-Geräte-ID (der Geräteschlüssel bleibt im Server) */
  tuyaId: string | null;
  host: string;
  channel: number;
  sensorHost: string | null;
  sensorInput: number | null;
  sensorInvert: boolean;
  /** Leinwand: Lieblingsposition in % (100 = ganz oben), „Runter“ fährt nur bis dorthin */
  coverPosition: number | null;
  /** Schalter: Bereich (eigene Karte), null = „Schalter“ */
  area: string | null;
  /** Schalter: Symbol */
  icon: SwitchIcon;
  /** „HH:MM“ oder null */
  autoClose: string | null;
  /** Gerät erreichbar? */
  online: boolean;
  /** Fehlertext für die Anzeige (ohne Zugangsdaten) */
  error: string | null;
  /** Schalter: an/aus und Leistung in W (falls der Shelly misst) */
  on: boolean | null;
  power: number | null;
  /** Leinwand */
  cover: { state: CoverState; position: number | null } | null;
  /** Garagentor: laut Sensor (null ohne Sensor oder nicht erreichbar) */
  garage: 'open' | 'closed' | null;
}

export interface HomeData {
  devices: HomeDevice[];
}

/** Payload des internen Ereignisses „garage“ (für die Benachrichtigungen) */
export interface GarageEvent {
  name: string;
  /** Eingestellte Uhrzeit „HH:MM“ */
  time: string;
  result: 'closed' | 'still-open' | 'unreachable';
}

interface Row {
  id: number;
  name: string;
  kind: DeviceKind;
  host: string;
  channel: number;
  sensor_host: string | null;
  sensor_input: number | null;
  sensor_invert: number;
  auto_close: string | null;
  sort: number;
  driver: 'shelly' | 'tuya';
  tuya_id: string | null;
  tuya_key: string | null;
  tuya_version: TuyaVersion | null;
  cover_position: number | null;
  area: string | null;
  icon: SwitchIcon;
}

export type SwitchIcon = 'lamp' | 'plug';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOST = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/;
/** So lange nach der eingestellten Uhrzeit wird das Schließen noch versucht (z. B. nach einem Neustart) */
const AUTO_WINDOW_MIN = 30;
/** Nach dem Impuls so lange warten, bis das Tor zu sein sollte */
export const VERIFY_MS = 60_000;

/** Für Tests: eigener Transport statt fetch */
const fetchers = new WeakMap<ModuleContext, ShellyFetch>();
export function useShellyFetch(ctx: ModuleContext, fetchFn: ShellyFetch): void {
  fetchers.set(ctx, fetchFn);
  clients.delete(ctx);
}

/** Für Tests: Tuya-Port und Cloud-Transport */
const tuyaHooks = new WeakMap<ModuleContext, { port?: number; cloudFetch?: CloudFetch; scanHosts?: string[] }>();
export function useTuyaTest(ctx: ModuleContext, hooks: { port?: number; cloudFetch?: CloudFetch; scanHosts?: string[] }): void {
  tuyaHooks.set(ctx, hooks);
  cloudCache.delete(ctx);
}

const clients = new WeakMap<ModuleContext, Map<string, ShellyClient>>();
function client(ctx: ModuleContext, host: string): ShellyClient {
  let map = clients.get(ctx);
  if (!map) clients.set(ctx, (map = new Map()));
  let c = map.get(host);
  if (!c) map.set(host, (c = new ShellyClient(host, ctx.config.shelly, fetchers.get(ctx))));
  return c;
}

const rows = (ctx: ModuleContext) => ctx.db.prepare('SELECT * FROM home_devices ORDER BY sort, id').all() as unknown as Row[];
const rowById = (ctx: ModuleContext, id: number) => ctx.db.prepare('SELECT * FROM home_devices WHERE id = ?').get(id) as Row | undefined;

const errorText = (err: unknown) =>
  err instanceof ShellyError || err instanceof TuyaError || err instanceof TuyaCloudError ? err.message : 'Gerät ist nicht erreichbar.';

/** Schlüssel in der Status-Tabelle: Shellys pro Adresse (ein Shelly, mehrere Geräte), Tuya pro Gerät */
const statusKey = (r: Pick<Row, 'driver' | 'host' | 'id'>) => (r.driver === 'tuya' ? `tuya:${r.id}` : r.host);

const tuyaCfg = (ctx: ModuleContext, r: Pick<Row, 'host' | 'tuya_id' | 'tuya_key' | 'tuya_version'>) => ({
  host: r.host,
  id: r.tuya_id ?? '',
  key: r.tuya_key ?? '',
  version: (r.tuya_version ?? '3.3') as TuyaVersion,
  port: tuyaHooks.get(ctx)?.port,
});

/** Tuya-Geräte vertragen nur eine Verbindung gleichzeitig: Abfragen und Schalten nacheinander */
const tuyaLocks = new Map<string, Promise<unknown>>();
function tuyaExclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = tuyaLocks.get(id) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  tuyaLocks.set(id, run);
  void run.catch(() => {}).finally(() => tuyaLocks.get(id) === run && tuyaLocks.delete(id));
  return run;
}

/** Letzter Tuya-Status: höchstens alle 10 s fragen (jede Abfrage ist eine eigene Verbindung) */
const tuyaCaches = new WeakMap<ModuleContext, Map<number, { at: number; status: ShellyStatus }>>();
const TUYA_POLL_MS = 10_000;

async function tuyaDeviceStatus(ctx: ModuleContext, r: Row): Promise<ShellyStatus> {
  let tuyaCache = tuyaCaches.get(ctx);
  if (!tuyaCache) tuyaCaches.set(ctx, (tuyaCache = new Map()));
  const cached = tuyaCache.get(r.id);
  if (cached && Date.now() - cached.at < TUYA_POLL_MS) return cached.status;
  const dps = await tuyaExclusive(r.tuya_id ?? String(r.id), () => tuyaStatus(tuyaCfg(ctx, r)));
  const power = tuyaPower(dps);
  const status: ShellyStatus = {
    switches: tuyaSwitches(dps).map((sw) => ({ id: sw.id, on: sw.on, power: sw.id === 1 ? power : null })),
    covers: [],
    inputs: [],
  };
  tuyaCache.set(r.id, { at: Date.now(), status });
  return status;
}

/** Status aller beteiligten Shellys, jeder Host nur einmal */
async function statuses(ctx: ModuleContext, list: Row[]): Promise<Map<string, ShellyStatus | Error>> {
  const hosts = new Set<string>();
  const tuyas: Row[] = [];
  for (const r of list) {
    if (r.driver === 'tuya') {
      tuyas.push(r);
      continue;
    }
    hosts.add(r.host);
    if (r.kind === 'garage' && r.sensor_host) hosts.add(r.sensor_host);
  }
  const out = new Map<string, ShellyStatus | Error>();
  await Promise.all([
    ...tuyas.map(async (r) => {
      try {
        out.set(statusKey(r), await tuyaDeviceStatus(ctx, r));
      } catch (err) {
        out.set(statusKey(r), err instanceof Error ? err : new Error(String(err)));
      }
    }),
    ...[...hosts].map(async (h) => {
      try {
        out.set(h, await client(ctx, h).status());
      } catch (err) {
        out.set(h, err instanceof Error ? err : new Error(String(err)));
      }
    }),
  ]);
  return out;
}

export function garageState(row: Pick<Row, 'host' | 'sensor_host' | 'sensor_input' | 'sensor_invert'>, all: Map<string, ShellyStatus | Error>): 'open' | 'closed' | null {
  if (row.sensor_input === null) return null;
  const s = all.get(row.sensor_host || row.host);
  if (!s || s instanceof Error) return null;
  const input = s.inputs.find((i) => i.id === row.sensor_input);
  if (!input) return null;
  // Standard: Eingang an = Reedkontakt geschlossen = Tor zu
  return input.on !== (row.sensor_invert === 1) ? 'closed' : 'open';
}

function view(row: Row, all: Map<string, ShellyStatus | Error>): HomeDevice {
  const s = all.get(statusKey(row));
  const base: HomeDevice = {
    id: row.id,
    name: row.name,
    kind: row.kind,
    driver: row.driver,
    tuyaId: row.tuya_id,
    host: row.host,
    channel: row.channel,
    sensorHost: row.sensor_host,
    sensorInput: row.sensor_input,
    sensorInvert: row.sensor_invert === 1,
    coverPosition: row.kind === 'cover' ? row.cover_position : null,
    area: row.kind === 'switch' ? row.area : null,
    icon: row.icon === 'lamp' ? 'lamp' : 'plug',
    autoClose: row.auto_close,
    online: !!s && !(s instanceof Error),
    error: s instanceof Error ? errorText(s) : null,
    on: null,
    power: null,
    cover: null,
    garage: null,
  };
  if (!s || s instanceof Error) {
    if (row.kind === 'garage') base.garage = garageState(row, all);
    return base;
  }
  if (row.kind === 'switch') {
    const sw = s.switches.find((x) => x.id === row.channel);
    if (!sw) return { ...base, error: row.driver === 'tuya' ? `Schalter ${row.channel} gibt es an dieser Steckdose nicht.` : `Kanal ${row.channel} gibt es an diesem Shelly nicht.` };
    return { ...base, on: sw.on, power: sw.power };
  }
  if (row.kind === 'cover') {
    const c = s.covers.find((x) => x.id === row.channel);
    if (!c) return { ...base, error: 'Der Shelly ist nicht im Rollladen-Modus.' };
    return { ...base, cover: { state: c.state, position: c.position } };
  }
  return { ...base, garage: garageState(row, all) };
}

async function load(ctx: ModuleContext): Promise<HomeData> {
  const list = rows(ctx);
  if (!list.length) return { devices: [] };
  const all = await statuses(ctx, list);
  return { devices: list.map((r) => view(r, all)) };
}

/** Garagentor: Zustand laut Sensor, frisch abgefragt */
async function readGarage(ctx: ModuleContext, row: Row): Promise<'open' | 'closed' | null> {
  const all = await statuses(ctx, [row]);
  const sensorStatus = all.get(row.sensor_host || row.host);
  if (sensorStatus instanceof Error) throw sensorStatus;
  return garageState(row, all);
}

/**
 * Abends schließen: jede Minute prüfen. Zur Uhrzeit (bis 30 min danach, falls der Container neu startete)
 * einmal am Tag den Sensor lesen; ist das Tor offen, Impuls geben und nach einer Minute nachsehen.
 */
export async function autoCloseTick(ctx: ModuleContext, verifyMs = VERIFY_MS): Promise<void> {
  const now = ctx.now();
  const local = toLocal(now.getTime(), ctx.config.timeZone);
  const garages = rows(ctx).filter((r) => r.kind === 'garage' && r.auto_close && TIME.test(r.auto_close) && r.sensor_input !== null);
  for (const row of garages) {
    const [h, m] = row.auto_close!.split(':').map(Number);
    const diff = local.minutes - (h * 60 + m);
    if (diff < 0 || diff > AUTO_WINDOW_MIN) continue;
    if (ctx.db.prepare('SELECT 1 FROM home_auto_log WHERE device_id = ? AND day = ?').get(row.id, local.date)) continue;
    const mark = (result: string) =>
      ctx.db.prepare('INSERT OR REPLACE INTO home_auto_log (device_id, day, result, at) VALUES (?, ?, ?, ?)').run(row.id, local.date, result, ctx.now().toISOString());
    const notify = (result: GarageEvent['result']) => ctx.bus?.emit('garage', { name: row.name, time: row.auto_close!, result } satisfies GarageEvent);

    let state: 'open' | 'closed' | null;
    try {
      state = await readGarage(ctx, row);
    } catch (err) {
      ctx.log?.warn({ device: row.id, err: errorText(err) }, 'Garagentor: Zustand nicht lesbar');
      // Bis zum Ende des Zeitfensters jede Minute erneut versuchen, dann Bescheid geben
      if (diff >= AUTO_WINDOW_MIN) {
        mark('unreachable');
        notify('unreachable');
      }
      continue;
    }
    if (state === 'closed') {
      mark('closed');
      ctx.log?.info({ device: row.id }, 'Garagentor: abends geprüft, ist zu');
      continue;
    }
    if (state === null) continue;
    // Offen → schließen. Sofort vermerken, damit es nie zwei Impulse gibt.
    mark('triggered');
    try {
      await client(ctx, row.host).run({ type: 'pulse', id: row.channel });
    } catch (err) {
      ctx.log?.warn({ device: row.id, err: errorText(err) }, 'Garagentor: Schließen fehlgeschlagen');
      notify('unreachable');
      continue;
    }
    ctx.log?.info({ device: row.id }, 'Garagentor: war offen, Schließen ausgelöst');
    ctx.audit.record({ actor: null, module: 'home', action: 'update', entityId: row.id, summary: `${row.name} war um ${row.auto_close} Uhr offen und wurde automatisch geschlossen` });
    void ctx.refresh();
    await new Promise((r) => setTimeout(r, verifyMs));
    let after: 'open' | 'closed' | null = null;
    try {
      after = await readGarage(ctx, row);
    } catch {
      after = null;
    }
    mark(after === 'closed' ? 'closed-auto' : 'still-open');
    notify(after === 'closed' ? 'closed' : 'still-open');
    void ctx.refresh();
  }
}

type Action = 'on' | 'off' | 'open' | 'close' | 'stop' | 'position';
const VERB: Record<DeviceKind, Partial<Record<Action, string>>> = {
  switch: { on: 'eingeschaltet', off: 'ausgeschaltet' },
  cover: { open: 'hochgefahren', close: 'heruntergefahren', stop: 'angehalten', position: 'auf die Lieblingsposition gefahren' },
  garage: { open: 'geöffnet', close: 'geschlossen' },
};

function shellyAction(row: Row, action: Action): ShellyAction {
  if (row.kind === 'switch') return { type: 'switch', id: row.channel, on: action === 'on' };
  if (row.kind === 'cover' && action === 'position') return { type: 'position', id: row.channel, pos: row.cover_position ?? 0 };
  if (row.kind === 'cover') return { type: 'cover', id: row.channel, go: action as 'open' | 'close' | 'stop' };
  return { type: 'pulse', id: row.channel };
}

interface DeviceInput {
  name: string;
  kind: DeviceKind;
  driver: 'shelly' | 'tuya';
  tuyaId: string | null;
  host: string;
  channel: number;
  sensorHost: string | null;
  sensorInput: number | null;
  sensorInvert: boolean;
  autoClose: string | null;
  coverPosition: number | null;
  area: string | null;
  icon: SwitchIcon;
}

/** Schalter: Bereich (frei, z. B. „Lampen“, „3D-Drucker“) und Symbol */
function switchLook(b: Record<string, unknown>, kind: DeviceKind): { area: string | null; icon: SwitchIcon } {
  if (kind !== 'switch') return { area: null, icon: 'plug' };
  const area = typeof b.area === 'string' ? b.area.trim().replace(/\s+/g, ' ') : '';
  if (area.length > 30) throw badRequest('Der Bereich darf höchstens 30 Zeichen lang sein.');
  return { area: area || null, icon: b.icon === 'lamp' ? 'lamp' : 'plug' };
}

function validDevice(body: unknown): DeviceInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 60) throw badRequest('Bitte einen Namen angeben (höchstens 60 Zeichen).');
  const kind = b.kind;
  if (kind !== 'switch' && kind !== 'cover' && kind !== 'garage') throw badRequest('Unbekannte Geräteart.');
  const host = typeof b.host === 'string' ? b.host.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
  const driver = b.driver === 'tuya' ? 'tuya' : 'shelly';
  if (driver === 'tuya') {
    if (kind !== 'switch') throw badRequest('Tuya geht nur für Steckdosen und Schalter.');
    const tuyaId = typeof b.tuyaId === 'string' ? b.tuyaId.trim() : '';
    if (!TUYA_ID.test(tuyaId)) throw badRequest('Bitte die Tuya-Steckdose aus der Liste wählen.');
    if (!HOST.test(host)) throw badRequest('Bitte die IP-Adresse der Steckdose angeben, z. B. 192.168.178.60.');
    const channel = Number(b.channel ?? 1);
    if (!Number.isInteger(channel) || channel < 1 || channel > 10) throw badRequest('Ungültiger Schalter.');
    return { name, kind, driver, tuyaId, host, channel, sensorHost: null, sensorInput: null, sensorInvert: false, autoClose: null, coverPosition: null, ...switchLook(b, kind) };
  }
  if (!HOST.test(host)) throw badRequest('Bitte die IP-Adresse des Shelly angeben, z. B. 192.168.178.50.');
  const channel = Number(b.channel ?? 0);
  if (!Number.isInteger(channel) || channel < 0 || channel > 7) throw badRequest('Ungültiger Kanal.');
  if (kind === 'cover') {
    const raw = b.coverPosition;
    const coverPosition = raw === null || raw === undefined || raw === '' ? null : Number(raw);
    if (coverPosition !== null && (!Number.isInteger(coverPosition) || coverPosition < 0 || coverPosition > 100)) {
      throw badRequest('Die Lieblingsposition muss zwischen 0 und 100 % liegen.');
    }
    return { name, kind, driver, tuyaId: null, host, channel, sensorHost: null, sensorInput: null, sensorInvert: false, autoClose: null, coverPosition, area: null, icon: 'plug' };
  }
  if (kind !== 'garage') return { name, kind, driver, tuyaId: null, host, channel, sensorHost: null, sensorInput: null, sensorInvert: false, autoClose: null, coverPosition: null, ...switchLook(b, kind) };
  const sensorInput = b.sensorInput === null || b.sensorInput === undefined || b.sensorInput === '' ? null : Number(b.sensorInput);
  // Eingänge 0–3, Shelly Plus Add-on ab 100
  if (sensorInput !== null && (!Number.isInteger(sensorInput) || sensorInput < 0 || sensorInput > 255)) throw badRequest('Ungültiger Sensor-Eingang.');
  const sensorHostRaw = typeof b.sensorHost === 'string' ? b.sensorHost.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
  if (sensorHostRaw && !HOST.test(sensorHostRaw)) throw badRequest('Ungültige Adresse für den Sensor-Shelly.');
  const autoClose = typeof b.autoClose === 'string' && b.autoClose ? b.autoClose : null;
  if (autoClose !== null && !TIME.test(autoClose)) throw badRequest('Bitte eine gültige Uhrzeit angeben.');
  if (autoClose !== null && sensorInput === null) throw badRequest('Automatisch schließen geht nur mit Tor-Sensor (sonst weiß das Dashboard nicht, ob das Tor offen ist).');
  return {
    name,
    kind,
    driver,
    tuyaId: null,
    host,
    channel,
    sensorHost: sensorHostRaw && sensorHostRaw !== host ? sensorHostRaw : null,
    sensorInput,
    sensorInvert: b.sensorInvert === true,
    autoClose,
    coverPosition: null,
    area: null,
    icon: 'plug',
  };
}

/** Geräteschlüssel nie in den Verlauf (der Verlauf ist im Dashboard sichtbar) */
const withoutKey = (r: Row) => ({ ...r, tuya_key: r.tuya_key ? '•••' : null });

/**
 * Tuya-Kategorien ohne Schalter (Melder, Sensoren, Kameras, Schlösser, Gateways) – meist batteriebetrieben oder
 * nicht lokal erreichbar, deshalb nicht zur Auswahl. Unbekannte Kategorien bleiben in der Liste.
 */
const NOT_SWITCHABLE = new Set(['ywbj', 'rqbj', 'cobj', 'co2bj', 'sj', 'sos', 'mcs', 'pir', 'wsdcg', 'ldcg', 'hjjcy', 'pm25', 'sp', 'ms', 'jtmspro', 'wg2', 'wfcon', 'zigbee']);

const TUYA_ID = /^[A-Za-z0-9]{10,32}$/;

/** Tuya-Cloud nur zum Einrichten: Geräteliste mit Schlüsseln, 10 min im Speicher */
const cloudCache = new WeakMap<ModuleContext, { at: number; devices: TuyaCloudDevice[] }>();
const CLOUD_CACHE_MS = 10 * 60_000;

async function cloudDevices(ctx: ModuleContext, fresh = false): Promise<TuyaCloudDevice[]> {
  const { accessId, accessSecret, region } = ctx.config.tuya;
  if (!accessId || !accessSecret) {
    throw badRequest('Für Tuya fehlen TUYA_ACCESS_ID und TUYA_ACCESS_SECRET (Tuya-Entwicklerkonto, siehe README → Zuhause).');
  }
  const cached = cloudCache.get(ctx);
  if (!fresh && cached && Date.now() - cached.at < CLOUD_CACHE_MS) return cached.devices;
  try {
    const devices = await new TuyaCloud({ region, accessId, accessSecret }, tuyaHooks.get(ctx)?.cloudFetch).devices();
    cloudCache.set(ctx, { at: Date.now(), devices });
    return devices;
  } catch (err) {
    throw new HttpError(502, errorText(err));
  }
}

/** Schlüssel aus der Cloud holen (neu, falls er sich durch erneutes Koppeln geändert hat) und Protokollversion erkennen */
async function tuyaSetup(ctx: ModuleContext, tuyaId: string, host: string) {
  let dev = (await cloudDevices(ctx)).find((d) => d.id === tuyaId);
  if (!dev) dev = (await cloudDevices(ctx, true)).find((d) => d.id === tuyaId);
  if (!dev) throw badRequest('Diese Steckdose ist im Tuya-Konto nicht (mehr) zu finden.');
  if (!dev.key) throw badRequest('Tuya liefert für diese Steckdose keinen Geräteschlüssel.');
  try {
    const found = await tuyaExclusive(tuyaId, () => tuyaDetect({ host, id: tuyaId, key: dev.key, port: tuyaHooks.get(ctx)?.port }));
    return { key: dev.key, version: found.version, dps: found.dps };
  } catch (err) {
    throw new HttpError(502, errorText(err));
  }
}

/**
 * Wo suchen? Die /24-Netze der bekannten Geräte im Heimnetz (Shellys, Fronius, Klingel, Kamera),
 * sonst das übliche Fritz!Box-Netz 192.168.178.x. Adressen anderer eingerichteter Geräte werden übersprungen.
 */
function scanHosts(ctx: ModuleContext, exceptId: number | null): string[] {
  const own = tuyaHooks.get(ctx)?.scanHosts;
  if (own) return own;
  const list = rows(ctx);
  const known = [
    ...list.flatMap((r) => [r.host, r.sensor_host]),
    ctx.config.energy.froniusHost,
    ctx.config.doorbell.url.replace(/^https?:\/\//, ''),
    ctx.config.doorbell.camera.host.replace(/^https?:\/\//, ''),
  ];
  const nets = new Set<string>();
  for (const h of known) {
    const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}(?::\d+)?(?:\/|$)/.exec(h ?? '');
    if (m && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(m[1] + '.')) nets.add(m[1]);
  }
  if (!nets.size) nets.add('192.168.178');
  const taken = new Set(list.filter((r) => r.id !== exceptId).map((r) => r.host));
  const out: string[] = [];
  for (const net of [...nets].slice(0, 4)) for (let i = 1; i < 255; i++) if (!taken.has(`${net}.${i}`)) out.push(`${net}.${i}`);
  return out;
}

function routes(app: FastifyInstance, ctx: ModuleContext): void {
  const refreshSoon = () => {
    void ctx.refresh();
    // Leinwand und Tor brauchen etwas, bis sich der Zustand ändert
    const t = setTimeout(() => void ctx.refresh(), 1_500);
    t.unref?.();
  };

  /** Alle Schalter eines Bereichs (z. B. „Lampen“) an oder aus – ein Eintrag im Verlauf */
  app.post('/api/home/areas/action', async (req) => {
    const user = requireUser(req);
    if (!user.home) throw new HttpError(403, 'Die Seite „Zuhause“ ist für dich nicht freigegeben.');
    const b = (req.body ?? {}) as { area?: unknown; action?: unknown };
    const area = typeof b.area === 'string' ? b.area : '';
    if (b.action !== 'on' && b.action !== 'off') throw badRequest('Diese Aktion gibt es nicht.');
    const on = b.action === 'on';
    const list = rows(ctx).filter((r) => r.kind === 'switch' && (r.area ?? 'Schalter') === area);
    if (!list.length) throw notFound('Bereich');
    const results = await Promise.all(
      list.map(async (row) => {
        try {
          if (row.driver === 'tuya') {
            await tuyaExclusive(row.tuya_id ?? String(row.id), () => tuyaSet(tuyaCfg(ctx, row), { [String(row.channel)]: on }));
            tuyaCaches.get(ctx)?.delete(row.id);
          } else {
            await client(ctx, row.host).run(shellyAction(row, b.action as Action));
          }
          return null;
        } catch {
          return row.name;
        }
      }),
    );
    const failed = results.filter((n): n is string => n !== null);
    if (failed.length < list.length) {
      ctx.audit.record({ actor: user, module: 'home', action: 'update', entityId: null, summary: `${user.name} hat alle ${area} ${on ? 'eingeschaltet' : 'ausgeschaltet'}` });
    }
    refreshSoon();
    if (failed.length === list.length) throw new HttpError(502, 'Keines der Geräte war erreichbar.');
    return { ok: true, failed };
  });

  app.post('/api/home/devices/:id/action', async (req) => {
    const user = requireUser(req);
    if (!user.home) throw new HttpError(403, 'Die Seite „Zuhause“ ist für dich nicht freigegeben.');
    const row = rowById(ctx, parseId((req.params as { id: string }).id));
    if (!row) throw notFound('Gerät');
    const action = ((req.body ?? {}) as { action?: string }).action as Action;
    const verb = VERB[row.kind][action];
    if (!verb) throw badRequest('Diese Aktion gibt es für das Gerät nicht.');
    if (action === 'position' && row.cover_position === null) throw badRequest('Für diese Leinwand ist keine Lieblingsposition eingestellt.');
    if (row.kind === 'garage' && row.sensor_input !== null) {
      // Nur einen Impuls geben, wenn das Tor nicht schon so steht – sonst würde es in die falsche Richtung fahren
      const state = await readGarage(ctx, row).catch(() => null);
      if ((action === 'open' && state === 'open') || (action === 'close' && state === 'closed')) {
        refreshSoon();
        return { ok: true, changed: false };
      }
    }
    try {
      if (row.driver === 'tuya') {
        await tuyaExclusive(row.tuya_id ?? String(row.id), () => tuyaSet(tuyaCfg(ctx, row), { [String(row.channel)]: action === 'on' }));
        tuyaCaches.get(ctx)?.delete(row.id);
      } else {
        await client(ctx, row.host).run(shellyAction(row, action));
      }
    } catch (err) {
      throw new HttpError(502, errorText(err));
    }
    ctx.audit.record({ actor: user, module: 'home', action: 'update', entityId: row.id, summary: `${user.name} hat ${row.name} ${verb}` });
    refreshSoon();
    return { ok: true, changed: true };
  });

  /** Einrichten: Shelly unter dieser Adresse fragen, was er kann (Kanäle, Eingänge, Rollladen-Modus) */
  app.post('/api/home/probe', async (req) => {
    requireAdmin(req);
    const host = String(((req.body ?? {}) as { host?: unknown }).host ?? '')
      .trim()
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '');
    if (!HOST.test(host)) throw badRequest('Bitte die IP-Adresse des Shelly angeben, z. B. 192.168.178.50.');
    const c = new ShellyClient(host, ctx.config.shelly, fetchers.get(ctx));
    try {
      const info = await c.identify();
      return { ...info, status: await c.status() };
    } catch (err) {
      throw new HttpError(502, errorText(err));
    }
  });

  /** Tuya: Geräte aus dem Konto (ohne Schlüssel) zur Auswahl */
  app.post('/api/home/tuya/devices', async (req) => {
    requireAdmin(req);
    const used = new Set(rows(ctx).map((r) => r.tuya_id).filter(Boolean));
    const list = (await cloudDevices(ctx, true)).filter((d) => !d.category || !NOT_SWITCHABLE.has(d.category));
    return {
      devices: list.map((d) => ({ id: d.id, name: d.name, product: d.product, category: d.category, online: d.online, used: used.has(d.id) })),
    };
  });

  /** Tuya: Steckdose unter dieser Adresse lokal ansprechen (Version, Schalter, Leistung) */
  app.post('/api/home/tuya/probe', async (req) => {
    requireAdmin(req);
    const b = (req.body ?? {}) as { tuyaId?: unknown; host?: unknown };
    const tuyaId = String(b.tuyaId ?? '').trim();
    const host = String(b.host ?? '').trim();
    if (!TUYA_ID.test(tuyaId)) throw badRequest('Bitte die Tuya-Steckdose aus der Liste wählen.');
    if (!HOST.test(host)) throw badRequest('Bitte die IP-Adresse der Steckdose angeben, z. B. 192.168.178.60.');
    const found = await tuyaSetup(ctx, tuyaId, host);
    return { version: found.version, switches: tuyaSwitches(found.dps), power: tuyaPower(found.dps) };
  });

  /** Tuya: Steckdose im Heimnetz suchen (offener Tuya-Port + passender Schlüssel) → IP */
  app.post('/api/home/tuya/find', async (req) => {
    requireAdmin(req);
    const b = (req.body ?? {}) as { tuyaId?: unknown; deviceId?: unknown };
    const tuyaId = String(b.tuyaId ?? '').trim();
    if (!TUYA_ID.test(tuyaId)) throw badRequest('Bitte die Tuya-Steckdose aus der Liste wählen.');
    let dev = (await cloudDevices(ctx)).find((d) => d.id === tuyaId);
    if (!dev) dev = (await cloudDevices(ctx, true)).find((d) => d.id === tuyaId);
    if (!dev) throw badRequest('Diese Steckdose ist im Tuya-Konto nicht (mehr) zu finden.');
    const exceptId = typeof b.deviceId === 'number' ? b.deviceId : null;
    const found = await tuyaFind(scanHosts(ctx, exceptId), { id: tuyaId, key: dev.key, port: tuyaHooks.get(ctx)?.port });
    if (!found) {
      throw new HttpError(
        404,
        'Steckdose im Heimnetz nicht gefunden. Ist sie eingesteckt und im WLAN (in der Tuya-App „online“)? Hält Home Assistant sie lokal verbunden, antwortet sie nicht.',
      );
    }
    return { host: found.host, version: found.version, switches: tuyaSwitches(found.dps), power: tuyaPower(found.dps) };
  });

  const tuyaFields = async (d: DeviceInput) => {
    if (d.driver !== 'tuya' || !d.tuyaId) return { key: null, version: null };
    const found = await tuyaSetup(ctx, d.tuyaId, d.host);
    return { key: found.key, version: found.version };
  };

  app.post('/api/home/devices', async (req, reply) => {
    const user = requireAdmin(req);
    const d = validDevice(req.body);
    const tuya = await tuyaFields(d);
    const at = ctx.now().toISOString();
    const sort = (ctx.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM home_devices').get() as { s: number }).s;
    const res = ctx.db
      .prepare(
        `INSERT INTO home_devices (name, kind, driver, tuya_id, tuya_key, tuya_version, host, channel, sensor_host, sensor_input, sensor_invert, auto_close, cover_position, area, icon,
           sort, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.name,
        d.kind,
        d.driver,
        d.tuyaId,
        tuya.key,
        tuya.version,
        d.host,
        d.channel,
        d.sensorHost,
        d.sensorInput,
        d.sensorInvert ? 1 : 0,
        d.autoClose,
        d.coverPosition,
        d.area,
        d.icon,
        sort,
        user.id,
        at,
        user.id,
        at,
      );
    const id = Number(res.lastInsertRowid);
    ctx.audit.record({ actor: user, module: 'home', action: 'create', entityId: id, summary: `${user.name} hat „${d.name}“ zu Zuhause hinzugefügt`, after: d });
    await ctx.refresh();
    return reply.code(201).send({ id });
  });

  app.put('/api/home/devices/:id', async (req) => {
    const user = requireAdmin(req);
    const id = parseId((req.params as { id: string }).id);
    const before = rowById(ctx, id);
    if (!before) throw notFound('Gerät');
    const d = validDevice(req.body);
    const tuya = await tuyaFields(d);
    ctx.db
      .prepare(
        `UPDATE home_devices SET name = ?, kind = ?, driver = ?, tuya_id = ?, tuya_key = ?, tuya_version = ?, host = ?, channel = ?,
         sensor_host = ?, sensor_input = ?, sensor_invert = ?, auto_close = ?, cover_position = ?, area = ?, icon = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        d.name,
        d.kind,
        d.driver,
        d.tuyaId,
        tuya.key,
        tuya.version,
        d.host,
        d.channel,
        d.sensorHost,
        d.sensorInput,
        d.sensorInvert ? 1 : 0,
        d.autoClose,
        d.coverPosition,
        d.area,
        d.icon,
        user.id,
        ctx.now().toISOString(),
        id,
      );
    tuyaCaches.get(ctx)?.delete(id);
    ctx.audit.record({ actor: user, module: 'home', action: 'update', entityId: id, summary: `${user.name} hat „${d.name}“ geändert`, before: withoutKey(before), after: d });
    await ctx.refresh();
    return { id };
  });

  app.delete('/api/home/devices/:id', async (req, reply) => {
    const user = requireAdmin(req);
    const id = parseId((req.params as { id: string }).id);
    const before = rowById(ctx, id);
    if (!before) throw notFound('Gerät');
    ctx.db.prepare('DELETE FROM home_devices WHERE id = ?').run(id);
    ctx.audit.record({ actor: user, module: 'home', action: 'delete', entityId: id, summary: `${user.name} hat „${before.name}“ aus Zuhause entfernt`, before: withoutKey(before) });
    await ctx.refresh();
    return noContent(reply);
  });
}

export const homeModule: DashboardModule<HomeData> = {
  id: 'home',
  title: 'Zuhause',
  // Eltern immer, andere nur, wenn freigegeben (Familie → Person → „Zuhause“); ohne Anmeldung nie
  visibleTo: (user) => user?.home === true,
  intervalMs: 5_000,
  staleAfterMs: 60_000,
  load,
  routes,
  start: (ctx) => {
    let running = false;
    const timer = setInterval(() => {
      if (running) return;
      running = true;
      autoCloseTick(ctx)
        .catch((err) => ctx.log?.warn({ err: err instanceof Error ? err.message : String(err) }, 'Garagentor: Fehler beim abendlichen Schließen'))
        .finally(() => (running = false));
    }, 60_000);
    timer.unref();
    return () => clearInterval(timer);
  },
};
