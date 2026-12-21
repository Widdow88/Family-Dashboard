import { createHash, createHmac } from 'node:crypto';

/**
 * Tuya-Cloud – nur, um einmalig die Liste der Geräte mit ihren lokalen Schlüsseln zu holen.
 * Geschaltet wird danach ausschließlich lokal (tuya.ts).
 * Zugang: Projekt auf iot.tuya.com („Cloud Development“), Tuya-/Smart-Life-App per QR-Code verknüpft,
 * Access ID + Access Secret (TUYA_ACCESS_ID / TUYA_ACCESS_SECRET), Rechenzentrum (TUYA_REGION, z. B. eu).
 */

export type CloudFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export interface TuyaCloudDevice {
  id: string;
  name: string;
  /** Geräteschlüssel – bleibt im Server */
  key: string;
  product: string | null;
  category: string | null;
  online: boolean | null;
}

const HOSTS: Record<string, string> = {
  eu: 'https://openapi.tuyaeu.com',
  weu: 'https://openapi-weaz.tuyaeu.com',
  us: 'https://openapi.tuyaus.com',
  eus: 'https://openapi-ueaz.tuyaus.com',
  cn: 'https://openapi.tuyacn.com',
  in: 'https://openapi.tuyain.com',
};

export function cloudHost(region: string): string {
  return HOSTS[region.trim().toLowerCase()] ?? HOSTS.eu;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Signatur nach Tuya: HMAC-SHA256(clientId + accessToken + t + nonce + stringToSign), Großbuchstaben */
export function signRequest(opts: { clientId: string; secret: string; accessToken?: string; t: string; method: string; path: string; body?: string }): string {
  const stringToSign = [opts.method, sha256(opts.body ?? ''), '', opts.path].join('\n');
  return createHmac('sha256', opts.secret)
    .update(opts.clientId + (opts.accessToken ?? '') + opts.t + stringToSign)
    .digest('hex')
    .toUpperCase();
}

export class TuyaCloudError extends Error {}

export class TuyaCloud {
  private base: string;
  private clientId: string;
  private secret: string;
  private fetchFn: CloudFetch;

  constructor(opts: { region: string; accessId: string; accessSecret: string }, fetchFn?: CloudFetch) {
    this.base = cloudHost(opts.region);
    this.clientId = opts.accessId;
    this.secret = opts.accessSecret;
    this.fetchFn = fetchFn ?? ((url, init) => fetch(url, init));
  }

  private async get(path: string, accessToken?: string): Promise<unknown> {
    const t = String(Date.now());
    const headers: Record<string, string> = {
      client_id: this.clientId,
      t,
      sign_method: 'HMAC-SHA256',
      sign: signRequest({ clientId: this.clientId, secret: this.secret, accessToken, t, method: 'GET', path }),
    };
    if (accessToken) headers.access_token = accessToken;
    let res: Response;
    try {
      res = await this.fetchFn(this.base + path, { headers, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new TuyaCloudError('Tuya-Cloud ist nicht erreichbar.');
    }
    const j = (await res.json().catch(() => null)) as { success?: boolean; result?: unknown; msg?: string; code?: number } | null;
    if (!j) throw new TuyaCloudError(`Tuya-Cloud antwortet mit HTTP ${res.status}.`);
    if (!j.success) throw new TuyaCloudError(cloudMessage(j.code, j.msg));
    return j.result;
  }

  /** Alle Geräte der verknüpften App-Konten, mit lokalem Schlüssel */
  async devices(): Promise<TuyaCloudDevice[]> {
    const token = (await this.get('/v1.0/token?grant_type=1')) as { access_token?: string };
    if (!token?.access_token) throw new TuyaCloudError('Tuya-Cloud hat keinen Zugang erteilt.');
    const out: TuyaCloudDevice[] = [];
    let lastRowKey = '';
    for (let page = 0; page < 20; page++) {
      const q = `/v1.0/iot-01/associated-users/devices?size=100${lastRowKey ? `&last_row_key=${encodeURIComponent(lastRowKey)}` : ''}`;
      const r = (await this.get(q, token.access_token)) as { devices?: Record<string, unknown>[]; has_more?: boolean; last_row_key?: string };
      for (const d of r.devices ?? []) {
        if (typeof d.id !== 'string' || typeof d.local_key !== 'string' || !d.local_key) continue;
        out.push({
          id: d.id,
          name: typeof d.name === 'string' ? d.name : d.id,
          key: d.local_key,
          product: typeof d.product_name === 'string' ? d.product_name : null,
          category: typeof d.category === 'string' ? d.category : null,
          online: typeof d.online === 'boolean' ? d.online : null,
        });
      }
      if (!r.has_more || !r.last_row_key) break;
      lastRowKey = r.last_row_key;
    }
    return out;
  }
}

/** Häufige Fehler verständlich, ohne Zugangsdaten */
function cloudMessage(code: number | undefined, msg: string | undefined): string {
  if (code === 1004) return 'Tuya-Cloud: Access ID oder Secret stimmt nicht (TUYA_ACCESS_ID/TUYA_ACCESS_SECRET).';
  if (code === 1106 || code === 1100)
    return 'Tuya-Cloud: keine Berechtigung – ist die Tuya-App im Projekt verknüpft und das Rechenzentrum (TUYA_REGION) richtig?';
  if (code === 28841002 || code === 28841105) return 'Tuya-Cloud: Der kostenlose Testzeitraum des Projekts ist abgelaufen – auf iot.tuya.com verlängern.';
  return `Tuya-Cloud meldet: ${msg ?? 'Fehler'}${code ? ` (${code})` : ''}`;
}
