/**
 * Bring! – inoffizielle Schnittstelle der Bring!-App (wie die Python-Bibliothek „bring-api“,
 * Grundlage der Home-Assistant-Integration).
 *
 *  - POST v2/bringauth (Formular: email, password) → access_token, uuid, bringListUUID
 *  - GET  bringusers/<uuid>/lists                 → Listen des Kontos
 *  - GET  v2/bringlists/<liste>                   → {items: {purchase: [...], recently: [...]}}
 *  - PUT  v2/bringlists/<liste>/items             → Änderungen (TO_PURCHASE, TO_RECENTLY, REMOVE)
 *
 * Artikel-IDs sind bei deutschen Listen die deutschen Katalognamen („Milch“) – keine Übersetzung nötig.
 */
import { ModuleError } from '../../core/module.ts';

const BASE_URL = 'https://api.getbring.com/rest/';
/** Öffentlicher Schlüssel der Bring!-App (steht so in jeder App-Installation, kein Geheimnis der Familie). */
const APP_API_KEY = 'cof4Nc6D8saplXjE3h3HXqHH8m7VU2i1Gs0g85Sp';
const TIMEOUT_MS = 10_000;

export class BringError extends ModuleError {}

export interface BringItem {
  uuid: string;
  name: string;
  spec: string;
}

export interface BringListItems {
  purchase: BringItem[];
  recently: BringItem[];
}

export type BringOperation = 'TO_PURCHASE' | 'TO_RECENTLY' | 'REMOVE';

type FetchFn = typeof fetch;

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toItems(value: unknown): BringItem[] {
  return (Array.isArray(value) ? value : [])
    .map(rec)
    .filter((i) => typeof i.itemId === 'string' && i.itemId)
    .map((i) => ({ uuid: String(i.uuid ?? ''), name: String(i.itemId), spec: String(i.specification ?? '').trim() }));
}

export function parseListItems(json: unknown): BringListItems {
  const items = rec(rec(json).items);
  return { purchase: toItems(items.purchase), recently: toItems(items.recently) };
}

export class BringClient {
  private email: string;
  private password: string;
  private fetchFn: FetchFn;
  private now: () => number;

  private token: string | null = null;
  private tokenUntil = 0;
  private userUuid = '';
  private publicUuid = '';
  private defaultList = '';

  constructor(options: { email: string; password: string; fetch?: FetchFn; now?: () => number }) {
    this.email = options.email;
    this.password = options.password;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? Date.now;
  }

  private headers(): Record<string, string> {
    return {
      'X-BRING-API-KEY': APP_API_KEY,
      'X-BRING-CLIENT': 'android',
      'X-BRING-APPLICATION': 'bring',
      'X-BRING-COUNTRY': 'DE',
      'X-BRING-USER-UUID': this.userUuid,
      'X-BRING-PUBLIC-USER-UUID': this.publicUuid,
      Authorization: this.token ? `Bearer ${this.token}` : 'Bearer',
    };
  }

  private async send(method: string, path: string, body?: { form?: Record<string, string>; json?: unknown }): Promise<Response> {
    const headers = this.headers();
    let payload: string | undefined;
    if (body?.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(body.form).toString();
    } else if (body?.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body.json);
    }
    try {
      return await this.fetchFn(BASE_URL + path, { method, headers, body: payload, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new BringError('Bring! ist nicht erreichbar.');
    }
  }

  async login(): Promise<void> {
    this.token = null;
    const res = await this.send('POST', 'v2/bringauth', { form: { email: this.email, password: this.password } });
    if (res.status === 401 || res.status === 400 || res.status === 404) {
      throw new BringError('Anmeldung bei Bring! abgelehnt – E-Mail und Passwort prüfen.');
    }
    if (!res.ok) throw new BringError(`Bring!-Anmeldung fehlgeschlagen (HTTP ${res.status}).`);
    const data = rec(await res.json().catch(() => null));
    if (typeof data.access_token !== 'string') throw new BringError('Bring! hat keine Anmeldung bestätigt.');
    this.token = data.access_token;
    this.userUuid = String(data.uuid ?? '');
    this.publicUuid = String(data.publicUuid ?? '');
    this.defaultList = String(data.bringListUUID ?? '');
    const expiresIn = Number(data.expires_in) || 3600;
    // etwas früher erneuern
    this.tokenUntil = this.now() + Math.max(60, expiresIn - 300) * 1000;
  }

  /** Angemeldete Anfrage; bei abgelaufener Anmeldung einmal neu anmelden. */
  private async request(method: string, path: string | (() => string), json?: unknown): Promise<Response> {
    if (!this.token || this.now() >= this.tokenUntil) await this.login();
    const p = () => (typeof path === 'function' ? path() : path);
    let res = await this.send(method, p(), json === undefined ? undefined : { json });
    if (res.status === 401) {
      await this.login();
      res = await this.send(method, p(), json === undefined ? undefined : { json });
    }
    if (!res.ok) throw new BringError(`Bring! antwortet mit HTTP ${res.status}.`);
    return res;
  }

  async lists(): Promise<{ uuid: string; name: string }[]> {
    const res = await this.request('GET', () => `bringusers/${this.userUuid}/lists`);
    const data = rec(await res.json().catch(() => null));
    return (Array.isArray(data.lists) ? data.lists : [])
      .map(rec)
      .filter((l) => typeof l.listUuid === 'string')
      .map((l) => ({ uuid: String(l.listUuid), name: String(l.name ?? '') }));
  }

  get defaultListUuid(): string {
    return this.defaultList;
  }

  async items(listUuid: string): Promise<BringListItems> {
    const res = await this.request('GET', `v2/bringlists/${encodeURIComponent(listUuid)}`);
    return parseListItems(await res.json().catch(() => null));
  }

  async change(listUuid: string, changes: { name: string; spec?: string; uuid: string; operation: BringOperation }[]): Promise<void> {
    await this.request('PUT', `v2/bringlists/${encodeURIComponent(listUuid)}/items`, {
      changes: changes.map((c) => ({
        accuracy: '0.0',
        altitude: '0.0',
        latitude: '0.0',
        longitude: '0.0',
        itemId: c.name,
        spec: c.spec ?? '',
        uuid: c.uuid,
        operation: c.operation,
      })),
      sender: '',
    });
  }
}
