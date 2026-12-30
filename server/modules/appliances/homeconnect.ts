/**
 * Home Connect (Bosch, Siemens, Neff, Gaggenau): offizielle Cloud-Schnittstelle der Hausgeräte.
 * Anmeldung per OAuth „Device Flow“: Das Dashboard zeigt einen Code, den man einmal bei Home Connect bestätigt.
 * Danach: Geräteliste, Zustand, aktives Programm und ein dauerhafter Ereignis-Strom (Server-Sent Events),
 * damit das Dashboard nicht ständig abfragen muss (Home Connect erlaubt nur 1000 Abrufe am Tag).
 */

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** Ablauf des Access-Tokens (ms seit 1970) */
  expiresAt: number;
}

export interface DeviceAuth {
  deviceCode: string;
  userCode: string;
  /** Seite zum Bestätigen, möglichst schon mit eingesetztem Code */
  url: string;
  expiresIn: number;
  interval: number;
}

export interface HcAppliance {
  haId: string;
  name: string;
  type: string;
  brand: string;
  connected: boolean;
}

export interface HcValue {
  key: string;
  value: unknown;
  displayvalue?: string;
  unit?: string;
  name?: string;
}

export interface HcProgram {
  key: string;
  name: string | null;
  options: HcValue[];
}

export interface HcEvent {
  /** KEEP-ALIVE, STATUS, EVENT, NOTIFY, CONNECTED, DISCONNECTED, PAIRED, DEPAIRED */
  type: string;
  haId: string;
  items: HcValue[];
}

/** Fehler der Schnittstelle; `auth` = Anmeldung ungültig, neu verbinden */
export class HomeConnectError extends Error {
  status: number;
  key: string | null;
  auth: boolean;
  retryAfterMs: number | null;
  constructor(message: string, status: number, key: string | null = null, auth = false, retryAfterMs: number | null = null) {
    super(message);
    this.status = status;
    this.key = key;
    this.auth = auth;
    this.retryAfterMs = retryAfterMs;
  }
}

export type HcFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Nur lesen: Geräte erkennen und beobachten (keine Steuerung) */
export const SCOPE = 'IdentifyAppliance Monitor';
const ACCEPT = 'application/vnd.bsh.sdk.v1+json';
/** Access-Token so lange vor Ablauf erneuern */
const REFRESH_EARLY_MS = 10 * 60_000;
/** Home Connect schickt spätestens alle 55 s ein KEEP-ALIVE; bleibt es länger aus, neu verbinden */
export const STREAM_IDLE_MS = 90_000;

export interface ClientOptions {
  apiUrl: string;
  clientId: string;
  clientSecret: string;
  loadTokens: () => Tokens | null;
  saveTokens: (tokens: Tokens) => void;
  now?: () => number;
  fetch?: HcFetch;
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

function retryAfter(res: Response): number | null {
  const v = Number(res.headers.get('retry-after'));
  return Number.isFinite(v) && v > 0 ? v * 1000 : null;
}

export class HomeConnectClient {
  private o: ClientOptions;
  private refreshing: Promise<Tokens> | null = null;

  constructor(options: ClientOptions) {
    this.o = options;
  }

  private now(): number {
    return this.o.now ? this.o.now() : Date.now();
  }

  private fetch(url: string, init?: RequestInit): Promise<Response> {
    return (this.o.fetch ?? fetch)(url, init);
  }

  private async form(path: string, params: Record<string, string>): Promise<{ res: Response; body: Record<string, unknown> }> {
    let res: Response;
    try {
      res = await this.fetch(`${this.o.apiUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new HomeConnectError('Home Connect ist nicht erreichbar.', 0);
    }
    return { res, body: await json(res) };
  }

  /** Schritt 1 der Anmeldung: Code anfordern, den man bei Home Connect bestätigt */
  async startDeviceAuth(): Promise<DeviceAuth> {
    const { res, body } = await this.form('/security/oauth/device_authorization', { client_id: this.o.clientId, scope: SCOPE });
    if (!res.ok || typeof body.device_code !== 'string' || typeof body.user_code !== 'string') {
      throw new HomeConnectError(
        res.status === 400 || res.status === 401
          ? 'Home Connect kennt die Client ID nicht. Bitte HOMECONNECT_CLIENT_ID prüfen (neue Anwendungen brauchen bis zu 30 Minuten).'
          : `Home Connect antwortet mit Fehler ${res.status}.`,
        res.status,
      );
    }
    return {
      deviceCode: body.device_code,
      userCode: body.user_code,
      url: String(body.verification_uri_complete ?? body.verification_uri ?? ''),
      expiresIn: Number(body.expires_in) || 300,
      interval: typeof body.interval === 'number' && body.interval >= 0 ? body.interval : 5,
    };
  }

  private tokensFrom(body: Record<string, unknown>, previousRefresh?: string): Tokens {
    if (typeof body.access_token !== 'string') throw new HomeConnectError('Home Connect hat keinen Zugang geschickt.', 502);
    const refresh = typeof body.refresh_token === 'string' ? body.refresh_token : previousRefresh;
    if (!refresh) throw new HomeConnectError('Home Connect hat keinen Zugang geschickt.', 502);
    return { accessToken: body.access_token, refreshToken: refresh, expiresAt: this.now() + (Number(body.expires_in) || 86_400) * 1000 };
  }

  /** Schritt 2: Wurde der Code schon bestätigt? `pending` = noch warten, `slow_down` = seltener fragen */
  async pollToken(deviceCode: string): Promise<Tokens | 'pending' | 'slow_down'> {
    const { res, body } = await this.form('/security/oauth/token', {
      grant_type: 'device_code',
      device_code: deviceCode,
      client_id: this.o.clientId,
      client_secret: this.o.clientSecret,
    });
    if (res.ok) {
      const tokens = this.tokensFrom(body);
      this.o.saveTokens(tokens);
      return tokens;
    }
    const error = String(body.error ?? '');
    if (error === 'authorization_pending') return 'pending';
    if (error === 'slow_down') return 'slow_down';
    if (error === 'access_denied') throw new HomeConnectError('Die Anmeldung wurde bei Home Connect abgelehnt.', res.status, error);
    if (error === 'expired_token') throw new HomeConnectError('Der Code ist abgelaufen. Bitte noch einmal verbinden.', res.status, error);
    if (error === 'invalid_client' || error === 'unauthorized_client')
      throw new HomeConnectError('Home Connect lehnt die Anwendung ab. Bitte Client ID und Client Secret prüfen.', res.status, error);
    throw new HomeConnectError(`Anmeldung bei Home Connect fehlgeschlagen (${error || res.status}).`, res.status, error || null);
  }

  /** Gültiges Access-Token, bei Bedarf erneuert (gleichzeitige Aufrufe teilen sich eine Erneuerung) */
  async accessToken(): Promise<string> {
    const tokens = this.o.loadTokens();
    if (!tokens) throw new HomeConnectError('Nicht mit Home Connect verbunden.', 401, null, true);
    if (tokens.expiresAt - this.now() > REFRESH_EARLY_MS) return tokens.accessToken;
    this.refreshing ??= this.refresh(tokens).finally(() => (this.refreshing = null));
    return (await this.refreshing).accessToken;
  }

  private async refresh(tokens: Tokens): Promise<Tokens> {
    const { res, body } = await this.form('/security/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: tokens.refreshToken,
      client_id: this.o.clientId,
      client_secret: this.o.clientSecret,
    });
    if (!res.ok) {
      const error = String(body.error ?? '');
      if (res.status === 429) throw new HomeConnectError('Home Connect: zu viele Anfragen, später erneut.', 429, error, false, retryAfter(res));
      if (res.status >= 500) throw new HomeConnectError('Home Connect ist gerade gestört.', res.status);
      // Zugang widerrufen oder abgelaufen: neu verbinden
      throw new HomeConnectError('Die Verbindung zu Home Connect ist abgelaufen. Bitte neu verbinden.', res.status, error || null, true);
    }
    const next = this.tokensFrom(body, tokens.refreshToken);
    this.o.saveTokens(next);
    return next;
  }

  private async get(path: string): Promise<Record<string, unknown>> {
    const token = await this.accessToken();
    let res: Response;
    try {
      res = await this.fetch(`${this.o.apiUrl}/api${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: ACCEPT, 'Accept-Language': 'de-DE' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new HomeConnectError('Home Connect ist nicht erreichbar.', 0);
    }
    const body = await json(res);
    if (res.ok) return (body.data ?? {}) as Record<string, unknown>;
    const err = (body.error ?? {}) as Record<string, unknown>;
    const key = typeof err.key === 'string' ? err.key : null;
    if (res.status === 401) throw new HomeConnectError('Die Verbindung zu Home Connect ist abgelaufen. Bitte neu verbinden.', 401, key, true);
    if (res.status === 429) throw new HomeConnectError('Home Connect: zu viele Anfragen, später erneut.', 429, key, false, retryAfter(res));
    throw new HomeConnectError(`Home Connect antwortet mit Fehler ${res.status}${key ? ` (${key})` : ''}.`, res.status, key);
  }

  async appliances(): Promise<HcAppliance[]> {
    const data = await this.get('/homeappliances');
    const list = Array.isArray(data.homeappliances) ? (data.homeappliances as Record<string, unknown>[]) : [];
    return list
      .filter((a) => typeof a.haId === 'string')
      .map((a) => ({
        haId: String(a.haId),
        name: String(a.name ?? a.type ?? 'Gerät'),
        type: String(a.type ?? ''),
        brand: String(a.brand ?? ''),
        connected: a.connected === true,
      }));
  }

  /** Zustand des Geräts; null, wenn es gerade nicht erreichbar ist */
  async status(haId: string): Promise<HcValue[] | null> {
    try {
      const data = await this.get(`/homeappliances/${encodeURIComponent(haId)}/status`);
      return Array.isArray(data.status) ? (data.status as HcValue[]) : [];
    } catch (err) {
      if (err instanceof HomeConnectError && (err.status === 409 || err.status === 404)) return null;
      throw err;
    }
  }

  /** Laufendes Programm; null, wenn keins läuft oder das Gerät aus ist */
  async activeProgram(haId: string): Promise<HcProgram | null> {
    try {
      const data = await this.get(`/homeappliances/${encodeURIComponent(haId)}/programs/active`);
      if (typeof data.key !== 'string') return null;
      return { key: data.key, name: typeof data.name === 'string' ? data.name : null, options: Array.isArray(data.options) ? (data.options as HcValue[]) : [] };
    } catch (err) {
      // 404 = kein Programm aktiv, 409 = Gerät nicht verbunden, 403 = Berechtigung fehlt: dann eben ohne Details
      if (err instanceof HomeConnectError && [403, 404, 409].includes(err.status)) return null;
      throw err;
    }
  }

  /** Ereignis-Strom aller Geräte; endet, wenn die Verbindung abbricht oder `signal` abbricht */
  async *events(signal: AbortSignal): AsyncGenerator<HcEvent> {
    const token = await this.accessToken();
    const idle = new AbortController();
    const both = AbortSignal.any([signal, idle.signal]);
    let res: Response;
    try {
      res = await this.fetch(`${this.o.apiUrl}/api/homeappliances/events`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream', 'Accept-Language': 'de-DE' },
        signal: both,
      });
    } catch {
      if (signal.aborted) return;
      throw new HomeConnectError('Home Connect ist nicht erreichbar.', 0);
    }
    if (!res.ok || !res.body) {
      if (res.status === 401) throw new HomeConnectError('Die Verbindung zu Home Connect ist abgelaufen. Bitte neu verbinden.', 401, null, true);
      throw new HomeConnectError(`Home Connect antwortet mit Fehler ${res.status}.`, res.status, null, false, retryAfter(res));
    }
    let timer = setTimeout(() => idle.abort(), STREAM_IDLE_MS);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch {
          if (signal.aborted) return;
          throw new HomeConnectError(idle.signal.aborted ? 'Home Connect meldet sich nicht mehr.' : 'Verbindung zu Home Connect unterbrochen.', 0);
        }
        if (chunk.done) return;
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(), STREAM_IDLE_MS);
        buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n?/g, '\n');
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = parseSseBlock(block);
          if (event) yield event;
        }
      }
    } finally {
      clearTimeout(timer);
      reader.cancel().catch(() => {});
    }
  }
}

/** Ein SSE-Block („event: …“, „data: …“, „id: …“) → Ereignis; KEEP-ALIVE und Kommentare → null */
export function parseSseBlock(block: string): HcEvent | null {
  let type = '';
  let id = '';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') type = value;
    else if (field === 'id') id = value;
    else if (field === 'data') data.push(value);
  }
  if (!type || type === 'KEEP-ALIVE') return null;
  let items: HcValue[] = [];
  const raw = data.join('\n').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      items = Array.isArray(parsed.items) ? (parsed.items as HcValue[]) : typeof parsed.key === 'string' ? [parsed as unknown as HcValue] : [];
      if (!id && typeof parsed.haId === 'string') id = parsed.haId;
    } catch {
      items = [];
    }
  }
  return id ? { type, haId: id, items } : null;
}
