import { ModuleError, type DashboardModule, type ModuleContext } from '../../core/module.ts';
import { HttpError, badRequest, noContent, requireAdmin } from '../../core/http.ts';
import { HomeConnectClient, HomeConnectError, type HcEvent, type HcFetch, type HcValue, type Tokens } from './homeconnect.ts';

/**
 * Hausgeräte über Home Connect (Waschmaschine, Backofen, Kochfeld …): zeigt immer alle Geräte,
 * ausgeschaltete grau. Nur lesen, keine Fernsteuerung (Backofen/Kochfeld aus der Ferne = Brandgefahr).
 * Zustand kommt live über den Ereignis-Strom von Home Connect; abgefragt wird nur beim Verbinden.
 */

export type ApplianceKind = 'washer' | 'dryer' | 'washerdryer' | 'dishwasher' | 'oven' | 'hob' | 'other';
export type ApplianceState = 'off' | 'ready' | 'delayed' | 'run' | 'pause' | 'finished' | 'error' | 'action';

export interface Appliance {
  id: string;
  name: string;
  kind: ApplianceKind;
  brand: string;
  state: ApplianceState;
  /** z. B. „Baumwolle 40°“ oder „Heißluft“ */
  program: string | null;
  /** Voraussichtlich fertig (ISO); die Oberfläche rechnet die Restzeit selbst herunter */
  finishAt: string | null;
  /** Fortschritt in % */
  progress: number | null;
  /** Backofen: eingestellte und aktuelle Temperatur (°C) */
  temperature: number | null;
  cavity: number | null;
  /** Fertig seit (ISO) */
  finishedAt: string | null;
  /** Läuft seit (ISO); die Oberfläche zählt hoch, wenn keine Dauer eingestellt ist */
  startedAt: string | null;
  /** Kurzzeitwecker des Geräts läuft ab um (ISO) */
  alarmAt: string | null;
  door: 'open' | 'closed' | null;
}

export interface AppliancesData {
  /** Mit Home Connect verbunden? Sonst zeigt die Kachel „Verbinden“ (nur Eltern) */
  linked: boolean;
  appliances: Appliance[];
}

/** Ereignis „appliance“ an die Erinnerungen */
export interface ApplianceEvent {
  rule: 'laundry' | 'oven';
  id: string;
  title: string;
  message: string;
}

interface Device {
  haId: string;
  name: string;
  kind: ApplianceKind;
  brand: string;
  connected: boolean;
  operation: string | null;
  power: string | null;
  door: 'open' | 'closed' | null;
  programKey: string | null;
  programName: string | null;
  temperatureOption: string | null;
  finishAt: number | null;
  progress: number | null;
  setpoint: number | null;
  cavity: number | null;
  finishedAt: number | null;
  startedAt: number | null;
  alarmAt: number | null;
  /** Erinnerung „liegt noch in der Maschine“ schon geschickt / nicht mehr nötig */
  leftDone: boolean;
  lastFinishNotice: number;
}

interface Pending {
  userCode: string;
  url: string;
  expiresAt: number;
  error: string | null;
  abort: AbortController;
}

interface Runtime {
  devices: Map<string, Device>;
  /** Ereignis-Strom steht */
  streaming: boolean;
  error: string | null;
  pending: Pending | null;
  /** Weckt die Hintergrund-Schleife (z. B. nach dem Verbinden) */
  wake: () => void;
  /** Bricht den laufenden Strom ab (z. B. nach dem Trennen) */
  restart: () => void;
}

/** Zeiten, in Tests verkürzbar */
export const timings = { minBackoffMs: 10_000, maxBackoffMs: 10 * 60_000, leftInMachineMs: 60 * 60_000, minPollMs: 1000 };

const runtimes = new WeakMap<ModuleContext, Runtime>();
const fetches = new WeakMap<ModuleContext, HcFetch>();
/** Für Tests: eigener Transport */
export function useHomeConnectFetch(ctx: ModuleContext, f: HcFetch): void {
  fetches.set(ctx, f);
}

function runtimeOf(ctx: ModuleContext): Runtime {
  let rt = runtimes.get(ctx);
  if (!rt) {
    rt = { devices: new Map(), streaming: false, error: null, pending: null, wake: () => {}, restart: () => {} };
    runtimes.set(ctx, rt);
  }
  return rt;
}

const TOKEN_KEY = 'homeconnect';

function loadTokens(ctx: ModuleContext): Tokens | null {
  const row = ctx.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(TOKEN_KEY) as { value: string } | undefined;
  if (!row) return null;
  try {
    const t = JSON.parse(row.value) as Tokens;
    return typeof t.accessToken === 'string' && typeof t.refreshToken === 'string' ? t : null;
  } catch {
    return null;
  }
}

function saveTokens(ctx: ModuleContext, tokens: Tokens | null): void {
  if (!tokens) ctx.db.prepare('DELETE FROM app_settings WHERE key = ?').run(TOKEN_KEY);
  else
    ctx.db
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(TOKEN_KEY, JSON.stringify(tokens));
}

function clientFor(ctx: ModuleContext): HomeConnectClient {
  const { apiUrl, clientId, clientSecret } = ctx.config.homeConnect;
  return new HomeConnectClient({
    apiUrl,
    clientId,
    clientSecret,
    loadTokens: () => loadTokens(ctx),
    saveTokens: (t) => saveTokens(ctx, t),
    now: () => ctx.now().getTime(),
    fetch: fetches.get(ctx),
  });
}

const KINDS: Record<string, ApplianceKind> = {
  Washer: 'washer',
  Dryer: 'dryer',
  WasherDryer: 'washerdryer',
  Dishwasher: 'dishwasher',
  Oven: 'oven',
  Hob: 'hob',
};

const last = (key: string) => key.slice(key.lastIndexOf('.') + 1);

/** Häufige Programme auf Deutsch, falls Home Connect keinen Namen mitschickt */
const PROGRAMS: Record<string, string> = {
  Cotton: 'Baumwolle',
  'Cotton.CottonEco': 'Eco 40-60',
  EasyCare: 'Pflegeleicht',
  Mix: 'Mix',
  DelicatesSilk: 'Fein/Seide',
  Wool: 'Wolle',
  Synthetic: 'Synthetik',
  Super153045: 'Super 15/30',
  Super1530: 'Super 15/30',
  Sensitive: 'Sensitiv',
  Towels: 'Handtücher',
  Shirts: 'Hemden',
  Sportswear: 'Sport',
  Outdoor: 'Outdoor',
  DownDuvet: 'Daunen',
  'DownDuvet.Duvet': 'Daunen',
  Rinse: 'Spülen',
  'Rinse.RinseSpinDrain': 'Spülen/Schleudern',
  Spin: 'Schleudern',
  'Spin.SpinDrain': 'Schleudern/Abpumpen',
  Drain: 'Abpumpen',
  DrumClean: 'Trommelreinigung',
  WashAndDry60: 'Waschen & Trocknen 60',
  WashAndDry90: 'Waschen & Trocknen 90',
  HotAir: 'Heißluft',
  HotAirEco: 'Heißluft Eco',
  HotAirGrilling: 'Umluftgrillen',
  TopBottomHeating: 'Ober-/Unterhitze',
  TopBottomHeatingEco: 'Ober-/Unterhitze Eco',
  PizzaSetting: 'Pizzastufe',
  BottomHeating: 'Unterhitze',
  GrillLargeArea: 'Grill groß',
  GrillSmallArea: 'Grill klein',
  PreHeating: 'Vorheizen',
  Defrost: 'Auftauen',
  KeepWarm: 'Warmhalten',
  PreheatOvenware: 'Geschirr vorwärmen',
  SlowCook: 'Niedertemperatur',
  Desiccation: 'Trocknen',
  FrozenHeatupSpecial: 'Tiefkühlgerichte',
  Microwave90Watt: 'Mikrowelle',
  Auto1: 'Auto 35–45°',
  Auto2: 'Auto 45–65°',
  Auto3: 'Auto 65–75°',
  Eco50: 'Eco 50°',
  Quick45: 'Schnell 45°',
  Intensiv70: 'Intensiv 70°',
};

export function programLabel(key: string | null, name: string | null): string | null {
  if (name) return name;
  if (!key) return null;
  const parts = key.split('.');
  const two = parts.slice(-2).join('.');
  return PROGRAMS[two] ?? PROGRAMS[parts[parts.length - 1]] ?? parts[parts.length - 1];
}

/** LaundryCare.Washer.EnumType.Temperature.GC40 → „40°“, Cold → „kalt“ */
export function temperatureLabel(value: string | null): string | null {
  if (!value) return null;
  const v = last(value);
  const m = /^(?:GC|UlStandard|Ul)?(\d+)$/.exec(v);
  if (m) return `${m[1]}°`;
  if (/cold/i.test(v)) return 'kalt';
  return null;
}

function newDevice(a: { haId: string; name: string; type: string; brand: string; connected: boolean }): Device {
  return {
    haId: a.haId,
    name: a.name,
    kind: KINDS[a.type] ?? 'other',
    brand: a.brand,
    connected: a.connected,
    operation: null,
    power: null,
    door: null,
    programKey: null,
    programName: null,
    temperatureOption: null,
    finishAt: null,
    progress: null,
    setpoint: null,
    cavity: null,
    finishedAt: null,
    startedAt: null,
    alarmAt: null,
    leftDone: true,
    lastFinishNotice: 0,
  };
}

const RUNNING = new Set(['Run', 'Pause', 'DelayedStart', 'ActionRequired', 'Aborting']);

export function stateOf(d: Device): ApplianceState {
  if (!d.connected) return 'off';
  switch (d.operation ? last(d.operation) : null) {
    case 'Run':
    case 'Aborting':
      return 'run';
    case 'Pause':
      return 'pause';
    case 'DelayedStart':
      return 'delayed';
    case 'Finished':
      return 'finished';
    case 'Error':
      return 'error';
    case 'ActionRequired':
      return 'action';
    case 'Ready':
      return d.power && last(d.power) !== 'On' ? 'off' : 'ready';
    case 'Inactive':
      return 'off';
  }
  return d.power && last(d.power) === 'On' ? 'ready' : 'off';
}

function view(d: Device, nowMs: number): Appliance {
  const state = stateOf(d);
  const active = state === 'run' || state === 'pause' || state === 'delayed' || state === 'finished' || state === 'action';
  const temp = d.kind === 'oven' ? null : temperatureLabel(d.temperatureOption);
  const program = active ? programLabel(d.programKey, d.programName) : null;
  return {
    id: d.haId,
    name: d.name,
    kind: d.kind,
    brand: d.brand,
    state,
    program: program && temp ? `${program} ${temp}` : program,
    finishAt: (state === 'run' || state === 'delayed' || state === 'pause') && d.finishAt ? new Date(d.finishAt).toISOString() : null,
    progress: state === 'run' || state === 'pause' ? d.progress : null,
    temperature: d.kind === 'oven' && active ? d.setpoint : null,
    cavity: d.kind === 'oven' && state !== 'off' ? d.cavity : null,
    finishedAt: state === 'finished' && d.finishedAt ? new Date(d.finishedAt).toISOString() : null,
    startedAt: (state === 'run' || state === 'pause') && d.startedAt ? new Date(d.startedAt).toISOString() : null,
    alarmAt: state !== 'off' && d.alarmAt && d.alarmAt > nowMs ? new Date(d.alarmAt).toISOString() : null,
    door: d.connected ? d.door : null,
  };
}

const ORDER: ApplianceKind[] = ['washer', 'washerdryer', 'dryer', 'dishwasher', 'oven', 'hob', 'other'];

/** Programm-Optionen und Zustände übernehmen (aus Abfrage oder Ereignis) */
function applyValue(d: Device, v: HcValue, nowMs: number): void {
  const { key, value } = v;
  const str = typeof value === 'string' ? value : null;
  const num = typeof value === 'number' ? value : null;
  switch (key) {
    case 'BSH.Common.Status.OperationState':
      if (str) d.operation = str;
      break;
    case 'BSH.Common.Setting.PowerState':
      if (str) d.power = str;
      break;
    case 'BSH.Common.Status.DoorState':
      if (str) d.door = last(str) === 'Open' ? 'open' : 'closed';
      break;
    case 'BSH.Common.Root.ActiveProgram':
      d.programKey = str;
      d.programName = v.displayvalue ?? null;
      break;
    case 'BSH.Common.Option.RemainingProgramTime':
    case 'BSH.Common.Option.FinishInRelative':
      if (num !== null) d.finishAt = num > 0 ? nowMs + num * 1000 : null;
      break;
    case 'BSH.Common.Option.ElapsedProgramTime':
      if (num !== null && num >= 0) d.startedAt = nowMs - num * 1000;
      break;
    case 'BSH.Common.Setting.AlarmClock':
      if (num !== null) d.alarmAt = num > 0 ? nowMs + num * 1000 : null;
      break;
    case 'BSH.Common.Option.ProgramProgress':
      if (num !== null) d.progress = num;
      break;
    case 'LaundryCare.Washer.Option.Temperature':
      d.temperatureOption = str;
      break;
    case 'Cooking.Oven.Option.SetpointTemperature':
      if (num !== null) d.setpoint = num;
      break;
    case 'Cooking.Oven.Status.CurrentCavityTemperature':
      if (num !== null) d.cavity = num;
      break;
  }
}

const LAUNDRY: ApplianceKind[] = ['washer', 'dryer', 'washerdryer', 'dishwasher'];

function finishedMessage(d: Device): ApplianceEvent | null {
  if (d.kind === 'oven') return { rule: 'oven', id: d.haId, title: `${d.name}: Zeit abgelaufen`, message: 'Das Programm ist zu Ende.' };
  if (!LAUNDRY.includes(d.kind)) return null;
  const title = d.kind === 'dishwasher' ? 'Das Geschirr ist fertig' : d.kind === 'dryer' ? 'Die Wäsche ist trocken' : 'Die Wäsche ist fertig';
  const program = programLabel(d.programKey, d.programName);
  return { rule: 'laundry', id: d.haId, title, message: program ? `${d.name} · ${program}` : d.name };
}

/** Ereignis „fertig“ höchstens einmal je Durchgang (Ereignis und Zustand „Finished“ kommen oft beide) */
function onFinished(ctx: ModuleContext, d: Device, nowMs: number): void {
  d.finishedAt ??= nowMs;
  if (nowMs - d.lastFinishNotice < 10 * 60_000) return;
  d.lastFinishNotice = nowMs;
  d.leftDone = !(d.kind === 'washer' || d.kind === 'washerdryer' || d.kind === 'dryer');
  const msg = finishedMessage(d);
  if (msg) ctx.bus?.emit('appliance', msg);
}

/** Ein Ereignis aus dem Strom verarbeiten: was danach zu tun ist (alles neu holen, Programm holen, nur anzeigen) */
export function handleEvent(ctx: ModuleContext, rt: Runtime, e: HcEvent): 'sync' | 'refresh' | 'program' | null {
  const nowMs = ctx.now().getTime();
  if (e.type === 'PAIRED' || e.type === 'DEPAIRED') return 'sync';
  const d = rt.devices.get(e.haId);
  if (!d) return e.type === 'CONNECTED' ? 'sync' : null;
  if (e.type === 'CONNECTED') {
    d.connected = true;
    return 'sync';
  }
  if (e.type === 'DISCONNECTED') {
    d.connected = false;
    d.operation = null;
    d.power = null;
    d.finishAt = null;
    d.progress = null;
    d.cavity = null;
    d.startedAt = null;
    d.alarmAt = null;
    // Ausgeschaltet: ob die Wäsche raus ist, wissen wir nicht mehr – dann nicht mehr erinnern
    d.leftDone = true;
    return 'refresh';
  }
  const before = stateOf(d);
  let needProgram = false;
  for (const item of e.items) {
    if (e.type === 'EVENT') {
      const present = typeof item.value !== 'string' || last(item.value) === 'Present';
      if (!present) continue;
      if (item.key === 'BSH.Common.Event.ProgramFinished') onFinished(ctx, d, nowMs);
      else if (item.key === 'Cooking.Oven.Event.PreheatFinished' || item.key === 'Cooking.Oven.Event.RegularPreheatFinished')
        ctx.bus?.emit('appliance', {
          rule: 'oven',
          id: d.haId,
          title: `${d.name} ist vorgeheizt`,
          message: d.setpoint ? `${d.setpoint} °C erreicht` : 'Temperatur erreicht',
        } satisfies ApplianceEvent);
      else if (item.key === 'BSH.Common.Event.AlarmClockElapsed' && d.kind === 'oven')
        ctx.bus?.emit('appliance', {
          rule: 'oven',
          id: d.haId,
          title: `${d.name}: Wecker abgelaufen`,
          message: 'Der Kurzzeitwecker ist abgelaufen.',
        } satisfies ApplianceEvent);
      continue;
    }
    if (item.key === 'BSH.Common.Status.DoorState' && typeof item.value === 'string' && last(item.value) === 'Open') d.leftDone = true;
    applyValue(d, item, nowMs);
    if (item.key === 'BSH.Common.Root.ActiveProgram' && item.value && !item.displayvalue) needProgram = true;
  }
  d.connected = true;
  const after = stateOf(d);
  if (after !== before) {
    if (after === 'finished' && (before === 'run' || before === 'pause')) onFinished(ctx, d, nowMs);
    if (after !== 'finished') d.finishedAt = null;
    if ((after === 'run' || after === 'delayed') && before !== 'run' && before !== 'pause' && before !== 'delayed') {
      d.finishedAt = null;
      // Ohne Angabe vom Gerät: ab jetzt hochzählen (ElapsedProgramTime überschreibt das)
      d.startedAt = after === 'run' ? nowMs : null;
      if (!d.programKey) needProgram = true;
    }
    if (after === 'off' || after === 'ready') {
      d.programKey = null;
      d.programName = null;
      d.finishAt = null;
      d.progress = null;
      d.temperatureOption = null;
      d.startedAt = null;
    }
  }
  return needProgram ? 'program' : 'refresh';
}

/** Zustand eines Geräts vollständig abfragen (beim Verbinden; 1–2 Abrufe) */
async function syncDevice(client: HomeConnectClient, d: Device, nowMs: number): Promise<void> {
  if (!d.connected) return;
  const status = await client.status(d.haId);
  if (status === null) {
    d.connected = false;
    return;
  }
  for (const v of status) applyValue(d, v, nowMs);
  if (d.operation && RUNNING.has(last(d.operation))) await syncProgram(client, d, nowMs);
  if (d.operation && last(d.operation) === 'Finished') d.finishedAt ??= nowMs;
}

async function syncProgram(client: HomeConnectClient, d: Device, nowMs: number): Promise<void> {
  const program = await client.activeProgram(d.haId);
  if (!program) return;
  d.programKey = program.key;
  d.programName = program.name;
  for (const o of program.options) applyValue(d, o, nowMs);
}

async function syncAll(ctx: ModuleContext, rt: Runtime, client: HomeConnectClient): Promise<void> {
  const list = await client.appliances();
  const nowMs = ctx.now().getTime();
  const next = new Map<string, Device>();
  for (const a of list) {
    const old = rt.devices.get(a.haId);
    const d = old ?? newDevice(a);
    Object.assign(d, { name: a.name, brand: a.brand, kind: KINDS[a.type] ?? 'other', connected: a.connected });
    next.set(a.haId, d);
  }
  rt.devices = next;
  for (const d of next.values()) {
    try {
      await syncDevice(client, d, nowMs);
    } catch (err) {
      if (err instanceof HomeConnectError && (err.auth || err.status === 429)) throw err;
      ctx.log?.warn({ appliance: d.name, err: err instanceof Error ? err.message : String(err) }, 'Hausgeräte: Zustand nicht gelesen');
    }
  }
}

const wait = (ms: number, signal: AbortSignal, wake?: (fn: () => void) => void) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    t.unref?.();
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
    wake?.(done);
  });

/** Hintergrund: verbinden, Zustand holen, Ereignis-Strom lesen; bei Fehlern mit wachsender Pause neu */
export function startStream(ctx: ModuleContext): () => void {
  const rt = runtimeOf(ctx);
  const stop = new AbortController();
  let streamAbort: AbortController | null = null;
  let wakeFn: (() => void) | null = null;
  rt.wake = () => wakeFn?.();
  rt.restart = () => {
    streamAbort?.abort();
    wakeFn?.();
  };
  const setError = (error: string | null, streaming: boolean) => {
    const changed = rt.error !== error || rt.streaming !== streaming;
    rt.error = error;
    rt.streaming = streaming;
    if (changed) void ctx.refresh();
  };

  const loop = async () => {
    let backoff = timings.minBackoffMs;
    while (!stop.signal.aborted) {
      if (!loadTokens(ctx)) {
        rt.devices.clear();
        setError(null, false);
        await wait(60 * 60_000, stop.signal, (fn) => (wakeFn = fn));
        continue;
      }
      const client = clientFor(ctx);
      streamAbort = new AbortController();
      const signal = AbortSignal.any([stop.signal, streamAbort.signal]);
      const started = Date.now();
      try {
        await syncAll(ctx, rt, client);
        setError(null, true);
        void ctx.refresh();
        for await (const e of client.events(signal)) {
          const what = handleEvent(ctx, rt, e);
          const d = rt.devices.get(e.haId);
          if (what === 'sync') {
            if (d && e.type === 'CONNECTED') await syncDevice(client, d, ctx.now().getTime()).catch(() => {});
            else await syncAll(ctx, rt, client);
          } else if (what === 'program' && d) await syncProgram(client, d, ctx.now().getTime()).catch(() => {});
          if (what) void ctx.refresh();
        }
        if (stop.signal.aborted) break;
        // Strom regulär beendet (Home Connect trennt gelegentlich): kurz warten, neu verbinden
        if (Date.now() - started > 5 * 60_000) backoff = timings.minBackoffMs;
        await wait(backoff, stop.signal, (fn) => (wakeFn = fn));
        backoff = Math.min(backoff * 2, timings.maxBackoffMs);
      } catch (err) {
        if (stop.signal.aborted) break;
        const hc = err instanceof HomeConnectError ? err : null;
        const message = hc ? hc.message : 'Home Connect ist nicht erreichbar.';
        ctx.log?.warn({ err: err instanceof Error ? err.message : String(err) }, 'Hausgeräte: Verbindung unterbrochen');
        if (hc?.auth) {
          // Zugang widerrufen/abgelaufen: Tokens weg, Eltern verbinden neu
          saveTokens(ctx, null);
          rt.devices.clear();
          setError(message, false);
          continue;
        }
        setError(message, false);
        if (Date.now() - started > 5 * 60_000) backoff = timings.minBackoffMs;
        await wait(Math.max(backoff, hc?.retryAfterMs ?? 0), stop.signal, (fn) => (wakeFn = fn));
        backoff = Math.min(backoff * 2, timings.maxBackoffMs);
      }
    }
  };
  void loop();

  // Wäsche liegt seit einer Stunde fertig in der Maschine (Tür nicht geöffnet)
  const reminder = setInterval(() => {
    const nowMs = ctx.now().getTime();
    for (const d of rt.devices.values()) {
      if (d.leftDone || !d.finishedAt || nowMs - d.finishedAt < timings.leftInMachineMs) continue;
      d.leftDone = true;
      if (stateOf(d) !== 'finished') continue;
      ctx.bus?.emit('appliance', {
        rule: 'laundry',
        id: d.haId,
        title: d.kind === 'dryer' ? 'Die Wäsche liegt noch im Trockner' : 'Die Wäsche liegt noch in der Maschine',
        message: `${d.name} ist seit ${Math.round((nowMs - d.finishedAt) / 60_000)} Minuten fertig.`,
      } satisfies ApplianceEvent);
    }
  }, 60_000);
  reminder.unref();

  return () => {
    stop.abort();
    clearInterval(reminder);
    rt.pending?.abort.abort();
  };
}

/** Anmeldung: Code anfordern und im Hintergrund warten, bis er bestätigt ist */
async function startLink(ctx: ModuleContext): Promise<Pending> {
  const rt = runtimeOf(ctx);
  rt.pending?.abort.abort();
  const client = clientFor(ctx);
  const auth = await client.startDeviceAuth();
  const pending: Pending = {
    userCode: auth.userCode,
    url: auth.url,
    expiresAt: ctx.now().getTime() + auth.expiresIn * 1000,
    error: null,
    abort: new AbortController(),
  };
  rt.pending = pending;
  const poll = async () => {
    let interval = Math.max(auth.interval * 1000, timings.minPollMs);
    while (!pending.abort.signal.aborted) {
      await wait(interval, pending.abort.signal);
      if (pending.abort.signal.aborted) return;
      if (ctx.now().getTime() > pending.expiresAt) {
        pending.error = 'Der Code ist abgelaufen. Bitte noch einmal verbinden.';
        return;
      }
      try {
        const result = await client.pollToken(auth.deviceCode);
        if (result === 'pending') continue;
        if (result === 'slow_down') {
          interval += 5000;
          continue;
        }
        if (rt.pending === pending) rt.pending = null;
        ctx.log?.info({}, 'Hausgeräte: mit Home Connect verbunden');
        rt.error = null;
        rt.wake();
        rt.restart();
        void ctx.refresh();
        return;
      } catch (err) {
        if (err instanceof HomeConnectError && err.status === 0) continue;
        pending.error = err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen.';
        return;
      }
    }
  };
  void poll();
  return pending;
}

function linkView(ctx: ModuleContext) {
  const rt = runtimeOf(ctx);
  if (loadTokens(ctx)) return { state: 'linked' as const };
  const p = rt.pending;
  if (p && p.error) return { state: 'failed' as const, error: p.error };
  if (p) return { state: 'pending' as const, userCode: p.userCode, url: p.url, expiresAt: new Date(p.expiresAt).toISOString() };
  return { state: 'none' as const, error: rt.error };
}

export const appliancesModule: DashboardModule<AppliancesData> = {
  id: 'appliances',
  title: 'Hausgeräte',
  // Daten kommen live über den Ereignis-Strom; load liest nur den Zwischenstand
  intervalMs: 5 * 60_000,
  staleAfterMs: Number.POSITIVE_INFINITY,
  isConfigured: (ctx) =>
    ctx.config.homeConnect.clientId && ctx.config.homeConnect.clientSecret
      ? true
      : 'Für Hausgeräte HOMECONNECT_CLIENT_ID und HOMECONNECT_CLIENT_SECRET eintragen.',
  load: (ctx) => {
    const rt = runtimeOf(ctx);
    const linked = loadTokens(ctx) !== null;
    if (linked && rt.error && !rt.streaming) throw new ModuleError(rt.error);
    const appliances = [...rt.devices.values()]
      .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, 'de'))
      .map((d) => view(d, ctx.now().getTime()));
    return { linked, appliances };
  },
  start: (ctx) => startStream(ctx),
  routes: (app, ctx) => {
    app.get('/api/appliances/link', async (req) => {
      requireAdmin(req);
      return linkView(ctx);
    });
    app.post('/api/appliances/link', async (req) => {
      const user = requireAdmin(req);
      if (!ctx.config.homeConnect.clientId || !ctx.config.homeConnect.clientSecret)
        throw badRequest('Bitte zuerst HOMECONNECT_CLIENT_ID und HOMECONNECT_CLIENT_SECRET in Unraid eintragen.');
      try {
        await startLink(ctx);
      } catch (err) {
        throw new HttpError(502, err instanceof Error ? err.message : 'Home Connect ist nicht erreichbar.');
      }
      ctx.audit.record({ actor: user, module: 'appliances', action: 'update', summary: `${user.name} verbindet Home Connect` });
      return linkView(ctx);
    });
    app.delete('/api/appliances/link', async (req, reply) => {
      const user = requireAdmin(req);
      const rt = runtimeOf(ctx);
      rt.pending?.abort.abort();
      rt.pending = null;
      saveTokens(ctx, null);
      rt.devices.clear();
      rt.error = null;
      rt.restart();
      ctx.audit.record({ actor: user, module: 'appliances', action: 'delete', summary: `${user.name} hat Home Connect getrennt` });
      await ctx.refresh();
      return noContent(reply);
    });
  },
};
