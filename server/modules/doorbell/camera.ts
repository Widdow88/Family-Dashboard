import { TwoNClient, nodeRequester, type Requester } from './twon.ts';

/**
 * Standbild direkt von einer Netzwerkkamera (statt über die Kamera der Klingel).
 * - Nur IP/Hostname (z. B. 192.168.178.26): Reolink-Schnittstelle `cgi-bin/api.cgi?cmd=Snap`,
 *   Zugangsdaten als Parameter, wie es Reolink verlangt. Erst http, wenn das nicht antwortet https.
 * - Vollständige Adresse mit Pfad (z. B. http://kamera/snapshot.jpg): andere Marken, Anmeldung per Digest oder Basic.
 * Fehlermeldungen enthalten nie Adresse oder Passwort.
 */

export class CameraError extends Error {}

export interface CameraConfig {
  host: string;
  user: string;
  password: string;
}

const TIMEOUT_MS = 10_000;
const LOGIN_FAILED = 'Anmeldung an der Kamera fehlgeschlagen (Benutzer oder Passwort falsch?).';

/** Gibt die Adresse an, die als eigene Bild-Adresse gilt (mit Pfad), sonst null. */
function customUrl(host: string): URL | null {
  if (!/^https?:\/\//i.test(host)) return null;
  try {
    const url = new URL(host);
    return url.pathname.length > 1 || url.search ? url : null;
  } catch {
    return null;
  }
}

/** Reolink-Adressen: ohne Schema erst http, dann https */
export function reolinkBases(host: string): string[] {
  const h = host.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(h)) return [h];
  return [`http://${h}`, `https://${h}`];
}

function isImage(contentType: string, body: Buffer): boolean {
  // JPEG beginnt mit FF D8; manche Kameras schicken keinen passenden Content-Type
  return body.length > 100 && (contentType.toLowerCase().includes('image/') || (body[0] === 0xff && body[1] === 0xd8));
}

/** Reolink antwortet bei Fehlern mit JSON, z. B. [{ "code": 1, "error": { "rspCode": -6, "detail": "please login first" } }] */
function reolinkError(body: Buffer): string {
  try {
    const data = JSON.parse(body.toString('utf8'));
    const err = (Array.isArray(data) ? data[0] : data)?.error ?? {};
    const code = Number(err.rspCode);
    const detail = String(err.detail ?? '').toLowerCase();
    if (detail.includes('locked')) return 'Anmeldung an der Kamera vorübergehend gesperrt (zu viele Fehlversuche).';
    // „invalid user“ (-27), „login failed“ (-7), „please login first“ (-6), „password wrong“
    if (code === -6 || code === -7 || code === -27 || detail.includes('login') || detail.includes('password') || detail.includes('invalid user')) {
      return LOGIN_FAILED;
    }
    if (code === -5 || detail.includes('max session')) return 'Kamera nimmt gerade keine Anmeldung an (zu viele Verbindungen).';
    if (code === -26 || detail.includes('ability')) return 'Dem Kamera-Benutzer fehlt das Recht für Standbilder.';
    return `Kamera liefert kein Bild (Fehler ${Number.isFinite(code) ? code : '?'}${detail ? `: ${detail.slice(0, 60)}` : ''}).`;
  } catch {
    return 'Kamera liefert kein Bild.';
  }
}

export class SnapshotCamera {
  private cfg: CameraConfig;
  private requester: Requester;
  /** Adresse, die zuletzt geantwortet hat (http oder https) */
  private workingBase: string | null = null;
  /** Reolink-Anmeldung per Token, falls Benutzer/Passwort in der Adresse nicht angenommen werden */
  private useToken = false;
  private token: { base: string; name: string; until: number } | null = null;

  constructor(cfg: CameraConfig, requester: Requester = nodeRequester) {
    this.cfg = cfg;
    this.requester = requester;
  }

  async snapshot(): Promise<Buffer> {
    const custom = customUrl(this.cfg.host);
    return custom ? this.customSnapshot(custom) : this.reolinkSnapshot();
  }

  private async reolinkSnapshot(): Promise<Buffer> {
    const bases = reolinkBases(this.cfg.host);
    const order = this.workingBase ? [this.workingBase, ...bases.filter((b) => b !== this.workingBase)] : bases;
    let lastError: unknown = null;
    for (const base of order) {
      try {
        return await this.reolinkAt(base);
      } catch (err) {
        if (err instanceof CameraError) {
          this.workingBase = base;
          throw err;
        }
        // nicht erreichbar → nächste Variante (https) probieren
        lastError = err;
      }
    }
    const reason = lastError instanceof Error ? lastError.message : '';
    throw new CameraError(`Kamera ist nicht erreichbar${reason ? ` (${reason.replace(/https?:\/\/\S+/g, '')})` : ''}.`);
  }

  /**
   * Erst wie in der Reolink-Doku mit Benutzer/Passwort in der Adresse; lehnt die Kamera das ab
   * (manche Firmware, v. a. bei Sonderzeichen im Passwort), Anmeldung per „Login“ und Token wie in Home Assistant.
   */
  private async reolinkAt(base: string): Promise<Buffer> {
    if (!this.token || this.token.base !== base || Date.now() > this.token.until) {
      if (!this.useToken) {
        const res = await this.snap(base, { user: this.cfg.user, password: this.cfg.password });
        this.workingBase = base;
        if (res.status === 200 && isImage(res.contentType, res.body)) return res.body;
        const message =
          res.status === 401 ? LOGIN_FAILED : res.status >= 400 && res.body.length === 0 ? `Kamera antwortet mit HTTP ${res.status}.` : reolinkError(res.body);
        if (message !== LOGIN_FAILED) throw new CameraError(message);
      }
      await this.login(base);
    }
    const res = await this.snap(base, { token: this.token!.name });
    this.workingBase = base;
    if (res.status === 200 && isImage(res.contentType, res.body)) return res.body;
    const message = reolinkError(res.body);
    this.token = null;
    throw new CameraError(message);
  }

  private snap(base: string, auth: Record<string, string>) {
    const url = new URL('/cgi-bin/api.cgi', base);
    url.searchParams.set('cmd', 'Snap');
    url.searchParams.set('channel', '0');
    url.searchParams.set('rs', Math.random().toString(36).slice(2, 12));
    for (const [k, v] of Object.entries(auth)) url.searchParams.set(k, v);
    return this.requester(url, {}, TIMEOUT_MS);
  }

  private async login(base: string): Promise<void> {
    const url = new URL('/cgi-bin/api.cgi', base);
    url.searchParams.set('cmd', 'Login');
    const body = JSON.stringify([{ cmd: 'Login', action: 0, param: { User: { Version: '0', userName: this.cfg.user, password: this.cfg.password } } }]);
    const res = await this.requester(url, {}, TIMEOUT_MS, undefined, { data: body, type: 'application/json' });
    this.workingBase = base;
    let token: { name?: unknown; leaseTime?: unknown } | undefined;
    try {
      const data = JSON.parse(res.body.toString('utf8'));
      token = (Array.isArray(data) ? data[0] : data)?.value?.Token;
    } catch {
      /* unten als Fehler */
    }
    if (typeof token?.name !== 'string' || !token.name) throw new CameraError(res.body.length ? reolinkError(res.body) : LOGIN_FAILED);
    const lease = Number(token.leaseTime) > 0 ? Number(token.leaseTime) : 3600;
    this.token = { base, name: token.name, until: Date.now() + (lease - 60) * 1000 };
    this.useToken = true;
  }

  private async customSnapshot(url: URL): Promise<Buffer> {
    const client = new TwoNClient(url.origin, this.cfg.user, this.cfg.password, this.requester);
    let res;
    try {
      res = await client.get(url.pathname + url.search, {}, TIMEOUT_MS);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.startsWith('Anmeldung')) throw new CameraError('Anmeldung an der Kamera fehlgeschlagen (Benutzer oder Passwort falsch?).');
      throw new CameraError('Kamera ist nicht erreichbar oder liefert kein Bild.');
    }
    if (!isImage(res.contentType, res.body)) throw new CameraError('Kamera liefert kein Bild.');
    return res.body;
  }
}
