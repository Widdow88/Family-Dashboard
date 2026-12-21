import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

/**
 * Kleiner Client für die HTTP-API der 2N-Türsprechstellen (IP Verso, IP Style …), nur im Heimnetz.
 * Antworten haben die Form { success: true, result: … } bzw. { success: false, error: { code, description } }.
 * 2N stellt pro Dienst Digest- oder Basic-Anmeldung ein; beides wird unterstützt.
 * Die Geräte haben ein selbst ausgestelltes Zertifikat, daher wird es bei https nicht geprüft.
 */

export class TwoNError extends Error {
  code: number | null;
  constructor(message: string, code: number | null = null) {
    super(message);
    this.code = code;
  }
}

/** Ein Eintrag aus /api/log/pull, z. B. { event: 'KeyPressed', params: { key: '%1' } } */
export interface TwoNEvent {
  id?: number;
  utcTime?: number;
  event: string;
  params?: Record<string, unknown>;
}

interface RawResponse {
  status: number;
  contentType: string;
  /** Alle WWW-Authenticate-Kopfzeilen einzeln (Node fügt sie sonst mit Komma zusammen) */
  challenges: string[];
  body: Buffer;
}

/** Ohne body: GET; mit body: POST (z. B. JSON für die Reolink-Anmeldung) */
export type Requester = (
  url: URL,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
  body?: { data: string; type: string },
) => Promise<RawResponse>;

/** Standard-Requester über node:http/https (fetch kann keine selbst ausgestellten Zertifikate) */
export const nodeRequester: Requester = (url, headers, timeoutMs, signal, body) =>
  new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: body ? 'POST' : 'GET',
        headers: body ? { ...headers, 'Content-Type': body.type, 'Content-Length': String(Buffer.byteLength(body.data)) } : headers,
        rejectUnauthorized: false,
        timeout: timeoutMs,
        signal,
      },
      (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > 10 * 1024 * 1024) req.destroy(new Error('Antwort zu groß'));
          else chunks.push(c);
        });
        res.on('end', () => {
          const challenges: string[] = [];
          for (let i = 0; i < res.rawHeaders.length; i += 2) {
            if (res.rawHeaders[i].toLowerCase() === 'www-authenticate') challenges.push(res.rawHeaders[i + 1]);
          }
          resolve({ status: res.statusCode ?? 0, contentType: String(res.headers['content-type'] ?? ''), challenges, body: Buffer.concat(chunks) });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', reject);
    req.end(body?.data);
  });

interface Challenge {
  scheme: 'digest' | 'basic';
  params: Record<string, string>;
}

/** Liest „Digest realm="…", nonce="…", qop="auth"“ */
export function parseChallenge(header: string): Challenge | null {
  const m = /^\s*(digest|basic)\b(.*)$/i.exec(header);
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const p of m[2].matchAll(/([a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/gi)) params[p[1].toLowerCase()] = p[2] ?? p[3];
  return { scheme: m[1].toLowerCase() as Challenge['scheme'], params };
}

const hashFor = (algorithm: string) => {
  const algo = algorithm.toUpperCase().startsWith('SHA-256') ? 'sha256' : 'md5';
  return (s: string) => createHash(algo).update(s).digest('hex');
};

/** Authorization-Kopfzeile für Digest (RFC 7616, qop=auth) */
export function digestHeader(ch: Record<string, string>, user: string, password: string, uri: string, nc: number, cnonce: string): string {
  const algorithm = ch.algorithm ?? 'MD5';
  const h = hashFor(algorithm);
  const ha1 = h(`${user}:${ch.realm ?? ''}:${password}`);
  const ha2 = h(`GET:${uri}`);
  const qop = ch.qop?.split(',').map((q) => q.trim()).includes('auth') ? 'auth' : null;
  const ncHex = nc.toString(16).padStart(8, '0');
  const response = qop ? h(`${ha1}:${ch.nonce}:${ncHex}:${cnonce}:${qop}:${ha2}`) : h(`${ha1}:${ch.nonce}:${ha2}`);
  const parts = [
    `username="${user}"`,
    `realm="${ch.realm ?? ''}"`,
    `nonce="${ch.nonce ?? ''}"`,
    `uri="${uri}"`,
    `algorithm=${algorithm}`,
    `response="${response}"`,
  ];
  if (ch.opaque !== undefined) parts.push(`opaque="${ch.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${ncHex}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(', ')}`;
}

export interface CameraCaps {
  resolutions: { width: number; height: number }[];
  sources: string[];
}

export class TwoNClient {
  private base: URL;
  private user: string;
  private password: string;
  private requester: Requester;
  /** Letzte Anmelde-Aufforderung des Geräts, damit nicht jede Anfrage zweimal laufen muss */
  private challenge: Challenge | null = null;
  private nc = 0;

  constructor(baseUrl: string, user: string, password: string, requester: Requester = nodeRequester) {
    this.base = new URL(baseUrl);
    this.user = user;
    this.password = password;
    this.requester = requester;
  }

  private authHeader(uri: string): Record<string, string> {
    const ch = this.challenge;
    if (!ch) return {};
    if (ch.scheme === 'basic') return { Authorization: `Basic ${Buffer.from(`${this.user}:${this.password}`).toString('base64')}` };
    this.nc += 1;
    return { Authorization: digestHeader(ch.params, this.user, this.password, uri, this.nc, randomBytes(8).toString('hex')) };
  }

  /** GET mit Anmeldung; bei 401 einmal mit frischer Aufforderung wiederholen. */
  async get(path: string, params: Record<string, string | number> = {}, timeoutMs = 10_000, signal?: AbortSignal): Promise<RawResponse> {
    const url = new URL(path, this.base);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const uri = url.pathname + url.search;
    let res = await this.requester(url, this.authHeader(uri), timeoutMs, signal);
    if (res.status === 401) {
      const offered = res.challenges.map(parseChallenge).filter((c): c is Challenge => c !== null);
      const next = offered.find((c) => c.scheme === 'digest') ?? offered.find((c) => c.scheme === 'basic') ?? null;
      if (!next) throw new TwoNError('Anmeldung an der Türklingel fehlgeschlagen.');
      this.challenge = next;
      this.nc = 0;
      res = await this.requester(url, this.authHeader(uri), timeoutMs, signal);
    }
    if (res.status === 401) {
      this.challenge = null;
      throw new TwoNError('Anmeldung an der Türklingel fehlgeschlagen (Benutzer oder Passwort falsch?).');
    }
    if (res.status >= 400) throw new TwoNError(`Türklingel antwortet mit HTTP ${res.status}`);
    return res;
  }

  /** Antwort als JSON; bei success:false Fehler mit 2N-Fehlercode */
  async call<T = Record<string, unknown>>(path: string, params: Record<string, string | number> = {}, timeoutMs = 10_000, signal?: AbortSignal): Promise<T> {
    const res = await this.get(path, params, timeoutMs, signal);
    let data: { success?: boolean; result?: T; error?: { code?: number; description?: string } };
    try {
      data = JSON.parse(res.body.toString('utf8'));
    } catch {
      throw new TwoNError('Unerwartete Antwort der Türklingel.');
    }
    if (!data.success) {
      const code = typeof data.error?.code === 'number' ? data.error.code : null;
      if (code === 10) throw new TwoNError('Dem Benutzer an der Türklingel fehlen Rechte (Kamera, System überwachen).', code);
      throw new TwoNError(`Türklingel meldet Fehler ${code ?? '?'}${data.error?.description ? ` (${data.error.description})` : ''}`, code);
    }
    return (data.result ?? {}) as T;
  }

  /** Welche Ereignisse das Gerät kennt (leer, wenn es das nicht verrät) */
  async logCaps(): Promise<string[]> {
    try {
      const r = await this.call<{ events?: unknown }>('/api/log/caps');
      return Array.isArray(r.events) ? r.events.filter((e): e is string => typeof e === 'string') : [];
    } catch {
      return [];
    }
  }

  async subscribe(events: string[]): Promise<number> {
    const r = await this.call<{ id?: unknown }>('/api/log/subscribe', { filter: events.join(',') });
    const id = Number(r.id);
    if (!Number.isFinite(id)) throw new TwoNError('Türklingel hat keine Abo-Kennung geliefert.');
    return id;
  }

  /** Wartet bis zu `timeoutSec` Sekunden auf neue Ereignisse (Long-Polling). */
  async pull(id: number, timeoutSec: number, signal?: AbortSignal): Promise<TwoNEvent[]> {
    const r = await this.call<{ events?: unknown }>('/api/log/pull', { id, timeout: timeoutSec }, (timeoutSec + 15) * 1000, signal);
    return Array.isArray(r.events) ? (r.events.filter((e) => e && typeof e === 'object' && typeof (e as TwoNEvent).event === 'string') as TwoNEvent[]) : [];
  }

  async unsubscribe(id: number): Promise<void> {
    await this.call('/api/log/unsubscribe', { id }).catch(() => {});
  }

  async cameraCaps(): Promise<CameraCaps> {
    const r = await this.call<{ jpegResolution?: unknown; sources?: unknown }>('/api/camera/caps');
    const resolutions = (Array.isArray(r.jpegResolution) ? r.jpegResolution : [])
      .map((x) => ({ width: Number((x as Record<string, unknown>)?.width), height: Number((x as Record<string, unknown>)?.height) }))
      .filter((x) => x.width > 0 && x.height > 0);
    const sources = (Array.isArray(r.sources) ? r.sources : [])
      .map((x) => (typeof x === 'string' ? x : String((x as Record<string, unknown>)?.source ?? '')))
      .filter(Boolean);
    return { resolutions, sources };
  }

  /** JPEG der eingebauten Kamera */
  async snapshot(width: number, height: number, source?: string): Promise<Buffer> {
    const params: Record<string, string | number> = { width, height };
    if (source) params.source = source;
    const res = await this.get('/api/camera/snapshot', params, 15_000);
    if (!res.contentType.toLowerCase().includes('image/') || res.body.length < 100) {
      // Fehler kommen als JSON
      let detail = '';
      try {
        const data = JSON.parse(res.body.toString('utf8'));
        detail = data?.error?.code !== undefined ? ` (Fehler ${data.error.code})` : '';
      } catch {
        /* egal */
      }
      throw new TwoNError(`Kein Kamerabild von der Türklingel${detail}.`);
    }
    return res.body;
  }
}

/** Größte JPEG-Auflösung bis 1280 px Breite (genug fürs Handy, klein genug für schnellen Versand) */
export function pickResolution(caps: CameraCaps): { width: number; height: number } {
  const fitting = caps.resolutions.filter((r) => r.width <= 1280).sort((a, b) => b.width * b.height - a.width * a.height);
  return fitting[0] ?? caps.resolutions.sort((a, b) => a.width * a.height - b.width * b.height)[0] ?? { width: 640, height: 480 };
}

const RING_STATES = ['ringing', 'alerting', 'ring'];

/**
 * Klingeltaste gedrückt? Ruftasten melden „%1“ … „%54“ (Ziffern der Tastatur nicht).
 * Ersatzweise: ausgehender Anruf klingelt (CallStateChanged) bzw. eine Rufsitzung der Klingel klingelt
 * (CallSessionStateChanged, neuere Firmware) – wie in der 2N-Integration für Home Assistant.
 */
export function isRing(e: TwoNEvent): boolean {
  const p = e.params ?? {};
  const state = String(p.state ?? p.status ?? '').toLowerCase();
  const direction = String(p.direction ?? '').toLowerCase();
  const originator = String(p.originator ?? '').toLowerCase();
  if (e.event === 'KeyPressed') return /^%\d{1,2}$/.test(String(p.key ?? ''));
  if (direction === 'incoming' || originator === 'incoming') return false;
  if (e.event === 'CallStateChanged') return direction === 'outgoing' && RING_STATES.includes(state);
  if (e.event === 'CallSessionStateChanged') return originator !== '' && RING_STATES.includes(state);
  return false;
}

export const RING_EVENTS = ['KeyPressed', 'CallStateChanged', 'CallSessionStateChanged'];
