/**
 * Schulmanager Online – inoffizielle Web-API (dieselbe, die login.schulmanager-online.de nutzt).
 * Vorbild: Home-Assistant-Integrationen „Schulmanager-homeassistant“ und „schulmanager-online-hass“.
 *
 *  - POST /api/login  {emailOrUsername, password, mobileApp, institutionId} → {jwt, user}
 *  - POST /api/calls  {bundleVersion, requests: [{moduleName, endpointName, parameters}]}
 *    mit „Authorization: Bearer <jwt>“ → {results: [{status, data}]}
 *
 * Kann jederzeit brechen. Zugangsdaten und Token verlassen dieses Modul nie
 * (keine Logs, keine Fehlermeldungen mit Inhalt).
 */

import { ModuleError } from '../../core/module.ts';

const BASE_URL = 'https://login.schulmanager-online.de';
/** Wird akzeptiert, wenn die echte Version nicht ermittelt werden kann (laut beiden Vorbildern). */
const FALLBACK_BUNDLE_VERSION = '0000000000';
const TOKEN_LIFETIME_MS = 50 * 60_000;
const BUNDLE_LIFETIME_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 15_000;

export class SchulmanagerError extends ModuleError {}

export interface Student {
  id: number;
  firstname: string;
  lastname: string;
}

export interface CallRequest {
  moduleName: string | null;
  endpointName: string;
  parameters: Record<string, unknown>;
}

export interface CallResult {
  status: number;
  data: unknown;
}

type FetchFn = typeof fetch;

export interface SchulmanagerOptions {
  email: string;
  password: string;
  /** Nur bei Konten mit mehreren Schulen nötig. */
  institutionId?: number | null;
  fetch?: FetchFn;
  now?: () => number;
}

const HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'de-DE,de;q=0.9',
  'Content-Type': 'application/json;charset=UTF-8',
  'User-Agent': 'Mozilla/5.0 (compatible; Familien-Dashboard)',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function toStudent(value: unknown): Student | null {
  const r = asRecord(value);
  const id = Number(r?.id);
  if (!r || !Number.isFinite(id)) return null;
  return { id, firstname: String(r.firstname ?? '').trim(), lastname: String(r.lastname ?? '').trim() };
}

/** Kinder aus der Login-Antwort: Eltern-Konten unter associatedParents, Schülerkonten direkt. */
export function extractStudents(user: unknown): Student[] {
  const u = asRecord(user) ?? {};
  const found: Student[] = [];
  const add = (s: Student | null) => {
    if (s && !found.some((f) => f.id === s.id)) found.push(s);
  };
  for (const parent of Array.isArray(u.associatedParents) ? u.associatedParents : []) add(toStudent(asRecord(parent)?.student));
  if (!found.length) {
    add(toStudent(u.associatedStudent));
    for (const s of Array.isArray(u.associatedStudents) ? u.associatedStudents : []) add(toStudent(s));
  }
  return found;
}

export class SchulmanagerClient {
  private email: string;
  private password: string;
  private institutionId: number | null;
  private fetchFn: FetchFn;
  private now: () => number;

  private token: string | null = null;
  private tokenUntil = 0;
  private bundleVersion: string | null = null;
  private bundleUntil = 0;
  students: Student[] = [];

  constructor(options: SchulmanagerOptions) {
    this.email = options.email;
    this.password = options.password;
    this.institutionId = options.institutionId ?? null;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? Date.now;
  }

  private async post(path: string, body: unknown, token?: string): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try {
      res = await this.fetchFn(`${BASE_URL}${path}`, {
        method: 'POST',
        headers: token ? { ...HEADERS, Authorization: `Bearer ${token}` } : HEADERS,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new SchulmanagerError('Schulmanager ist nicht erreichbar.');
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      // keine JSON-Antwort – Status reicht für die Fehlermeldung
    }
    return { status: res.status, json };
  }

  async login(): Promise<void> {
    const { status, json } = await this.post('/api/login', {
      emailOrUsername: this.email,
      password: this.password,
      mobileApp: false,
      institutionId: this.institutionId,
    });
    const data = asRecord(json) ?? {};
    if (status === 401 || status === 403) throw new SchulmanagerError('Anmeldung bei Schulmanager abgelehnt – E-Mail und Passwort prüfen.');
    if (status !== 200) throw new SchulmanagerError(`Schulmanager-Anmeldung fehlgeschlagen (HTTP ${status}).`);
    if (Array.isArray(data.multipleAccounts)) {
      throw new SchulmanagerError('Das Konto gehört zu mehreren Schulen – SCHULMANAGER_INSTITUTION_ID einstellen.');
    }
    if (data.requireTwoFactorEmailCode || data.requireTOTP) {
      throw new SchulmanagerError('Zwei-Faktor-Anmeldung wird vom Dashboard nicht unterstützt.');
    }
    if (typeof data.jwt !== 'string' || !data.jwt) throw new SchulmanagerError('Schulmanager hat keine Anmeldung bestätigt.');
    this.token = data.jwt;
    this.tokenUntil = this.now() + TOKEN_LIFETIME_MS;
    this.students = extractStudents(data.user);
  }

  /** Die Web-App schickt ihre Versionskennung mit; fehlt sie, klappt meist auch ein Platzhalter. */
  private async ensureBundleVersion(): Promise<string> {
    if (this.bundleVersion && this.now() < this.bundleUntil) return this.bundleVersion;
    let version: string | null = null;
    try {
      const html = await (await this.fetchFn(`${BASE_URL}/`, { headers: { 'User-Agent': HEADERS['User-Agent'] }, signal: AbortSignal.timeout(TIMEOUT_MS) })).text();
      const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+\.js)["']/gi)].map((m) => new URL(m[1], `${BASE_URL}/`).href);
      for (const url of scripts.filter((u) => u.startsWith(BASE_URL)).slice(0, 5)) {
        const js = await (await this.fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })).text();
        version = findBundleVersion(js);
        if (version) break;
      }
    } catch {
      // Platzhalter verwenden
    }
    this.bundleVersion = version ?? FALLBACK_BUNDLE_VERSION;
    this.bundleUntil = this.now() + BUNDLE_LIFETIME_MS;
    return this.bundleVersion;
  }

  /** Mehrere Abfragen in einem Aufruf; meldet sich bei Bedarf (neu) an. */
  async calls(requests: CallRequest[]): Promise<CallResult[]> {
    if (!this.token || this.now() >= this.tokenUntil) await this.login();
    const bundleVersion = await this.ensureBundleVersion();
    let res = await this.post('/api/calls', { bundleVersion, requests }, this.token!);
    if (res.status === 401) {
      await this.login();
      res = await this.post('/api/calls', { bundleVersion, requests }, this.token!);
    }
    if (res.status !== 200) throw new SchulmanagerError(`Schulmanager antwortet mit HTTP ${res.status}.`);
    const results = asRecord(res.json)?.results;
    if (!Array.isArray(results)) throw new SchulmanagerError('Unerwartete Antwort von Schulmanager.');
    return requests.map((_, i) => {
      const r = asRecord(results[i]);
      return { status: Number(r?.status ?? 0), data: r?.data ?? null };
    });
  }
}

export function findBundleVersion(js: string): string | null {
  const literal = /bundleVersion\s*:\s*["']([a-f0-9]{10})["']/i.exec(js);
  if (literal) return literal[1];
  const ident = /bundleVersion\s*:\s*([A-Za-z_$][\w$]*)/.exec(js);
  if (ident) {
    const def = new RegExp(`\\b(?:const|let|var)\\s+${ident[1].replace(/\$/g, '\\$')}\\s*=\\s*["']([a-f0-9]{10})["']`).exec(js);
    if (def) return def[1];
  }
  return /bundleVersion[\s\S]{0,120}?["']([a-f0-9]{10})["']/i.exec(js)?.[1] ?? null;
}
