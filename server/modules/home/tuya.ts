import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { Socket } from 'node:net';
import { crc32 } from 'node:zlib';

/**
 * Tuya-Geräte (z. B. Steckdosen) lokal im WLAN steuern, ohne Cloud – nach dem Vorbild von „tinytuya“.
 * TCP-Port 6668, jedes Gerät hat einen eigenen Schlüssel („local key“, einmalig aus dem Tuya-Entwicklerkonto).
 *
 * Protokollversionen:
 *  - 3.3: Rahmen 0x55AA mit CRC32, Inhalt AES-128-ECB mit dem Geräteschlüssel
 *  - 3.4: Rahmen 0x55AA mit HMAC-SHA256, vorher Sitzungsschlüssel aushandeln, Inhalt AES-128-ECB
 *  - 3.5: Rahmen 0x6699, AES-128-GCM, Sitzungsschlüssel wie 3.4
 */

export type TuyaVersion = '3.3' | '3.4' | '3.5';
export const TUYA_VERSIONS: TuyaVersion[] = ['3.3', '3.4', '3.5'];

export const CMD = {
  SESS_KEY_NEG_START: 3,
  SESS_KEY_NEG_RESP: 4,
  SESS_KEY_NEG_FINISH: 5,
  CONTROL: 7,
  STATUS: 8,
  HEART_BEAT: 9,
  DP_QUERY: 10,
  CONTROL_NEW: 13,
  DP_QUERY_NEW: 16,
} as const;

/** Befehle ohne „3.x“-Kopf im Inhalt */
const NO_HEADER = new Set<number>([CMD.DP_QUERY, CMD.DP_QUERY_NEW, CMD.HEART_BEAT, CMD.SESS_KEY_NEG_START, CMD.SESS_KEY_NEG_RESP, CMD.SESS_KEY_NEG_FINISH]);

const PREFIX_55AA = 0x000055aa;
const SUFFIX_55AA = 0x0000aa55;
const PREFIX_6699 = 0x00006699;
const SUFFIX_6699 = 0x00009966;

export type Dps = Record<string, unknown>;

export class TuyaError extends Error {}

// ---------- Verschlüsselung ----------

export function ecbEncrypt(key: Buffer, data: Buffer, pad = true): Buffer {
  const c = createCipheriv('aes-128-ecb', key, null);
  c.setAutoPadding(pad);
  return Buffer.concat([c.update(data), c.final()]);
}

export function ecbDecrypt(key: Buffer, data: Buffer): Buffer {
  const d = createDecipheriv('aes-128-ecb', key, null);
  return Buffer.concat([d.update(data), d.final()]);
}

function gcmEncrypt(key: Buffer, iv: Buffer, plain: Buffer, aad?: Buffer): { ct: Buffer; tag: Buffer } {
  const c = createCipheriv('aes-128-gcm', key, iv);
  if (aad) c.setAAD(aad);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { ct, tag: c.getAuthTag() };
}

function gcmDecrypt(key: Buffer, iv: Buffer, ct: Buffer, tag: Buffer, aad: Buffer): Buffer {
  const d = createDecipheriv('aes-128-gcm', key, iv);
  d.setAAD(aad);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();
const versionHeader = (v: TuyaVersion) => Buffer.concat([Buffer.from(v), Buffer.alloc(12)]);

// ---------- Rahmen ----------

export interface Frame {
  seq: number;
  cmd: number;
  /** Rohinhalt (bei 0x55AA ohne Prüfsumme, mit evtl. Rückgabecode; bei 0x6699 entschlüsselt) */
  payload: Buffer;
}

/** 0x55AA-Rahmen; key = null → CRC32 (3.3), sonst HMAC-SHA256 (3.4) */
export function pack55AA(seq: number, cmd: number, payload: Buffer, hmacKey: Buffer | null): Buffer {
  const checkLen = hmacKey ? 32 : 4;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(PREFIX_55AA, 0);
  header.writeUInt32BE(seq, 4);
  header.writeUInt32BE(cmd, 8);
  header.writeUInt32BE(payload.length + checkLen + 4, 12);
  const data = Buffer.concat([header, payload]);
  let check: Buffer;
  if (hmacKey) check = hmac(hmacKey, data);
  else {
    check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(data) >>> 0, 0);
  }
  const suffix = Buffer.alloc(4);
  suffix.writeUInt32BE(SUFFIX_55AA, 0);
  return Buffer.concat([data, check, suffix]);
}

/** 0x6699-Rahmen (3.5): Kopf als AAD, Inhalt AES-GCM mit zufälligem 12-Byte-IV */
export function pack6699(seq: number, cmd: number, plain: Buffer, key: Buffer, iv: Buffer = randomBytes(12)): Buffer {
  const header = Buffer.alloc(18);
  header.writeUInt32BE(PREFIX_6699, 0);
  header.writeUInt16BE(0, 4);
  header.writeUInt32BE(seq, 6);
  header.writeUInt32BE(cmd, 10);
  header.writeUInt32BE(plain.length + 12 + 16, 14);
  const { ct, tag } = gcmEncrypt(key, iv, plain, header.subarray(4));
  const suffix = Buffer.alloc(4);
  suffix.writeUInt32BE(SUFFIX_6699, 0);
  return Buffer.concat([header, iv, ct, tag, suffix]);
}

/**
 * Liest vollständige Rahmen aus dem Puffer. Gibt die Rahmen und den unverbrauchten Rest zurück.
 * hmacKey/gcmKey prüfen bzw. entschlüsseln; ein Rahmen mit falscher Prüfsumme wirft (falscher Schlüssel).
 */
export function unpackFrames(buf: Buffer, keys: { hmacKey: Buffer | null; gcmKey: Buffer | null }): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let off = 0;
  while (buf.length - off >= 16) {
    const prefix = buf.readUInt32BE(off);
    if (prefix === PREFIX_55AA) {
      const len = buf.readUInt32BE(off + 12);
      const total = 16 + len;
      if (buf.length - off < total) break;
      const frame = buf.subarray(off, off + total);
      const checkLen = keys.hmacKey ? 32 : 4;
      const body = frame.subarray(0, total - checkLen - 4);
      const check = frame.subarray(total - checkLen - 4, total - 4);
      if (keys.hmacKey) {
        if (!hmac(keys.hmacKey, body).equals(check)) throw new TuyaError('Prüfsumme falsch – passt der Geräteschlüssel?');
      } else if (crc32(body) >>> 0 !== check.readUInt32BE(0)) {
        throw new TuyaError('Prüfsumme falsch.');
      }
      frames.push({ seq: frame.readUInt32BE(4), cmd: frame.readUInt32BE(8), payload: Buffer.from(body.subarray(16)) });
      off += total;
    } else if (prefix === PREFIX_6699) {
      if (buf.length - off < 18) break;
      const len = buf.readUInt32BE(off + 14);
      const total = 18 + len + 4;
      if (buf.length - off < total) break;
      const frame = buf.subarray(off, off + total);
      if (!keys.gcmKey) throw new TuyaError('Unerwartete Antwort (Protokoll 3.5).');
      const iv = frame.subarray(18, 30);
      const tag = frame.subarray(total - 4 - 16, total - 4);
      const ct = frame.subarray(30, total - 4 - 16);
      let plain: Buffer;
      try {
        plain = gcmDecrypt(keys.gcmKey, iv, ct, tag, frame.subarray(4, 18));
      } catch {
        throw new TuyaError('Entschlüsseln fehlgeschlagen – passt der Geräteschlüssel?');
      }
      frames.push({ seq: frame.readUInt32BE(6), cmd: frame.readUInt32BE(10), payload: plain });
      off += total;
    } else {
      // Müll überspringen bis zum nächsten bekannten Anfang
      off += 1;
    }
  }
  return { frames, rest: buf.subarray(off) };
}

/**
 * Antworten des Geräts beginnen meist mit einem 4-Byte-Rückgabecode. Verschlüsselte Inhalte sind ein Vielfaches
 * von 16 Byte (ggf. plus 15 Byte „3.x“-Kopf), daran lässt er sich erkennen.
 */
export function stripRetcode(payload: Buffer): Buffer {
  const r = payload.length % 16;
  if ((r === 4 || r === 3) && payload.length >= 4) return payload.subarray(4);
  return payload;
}

/** 3.5: entschlüsselter Inhalt ggf. mit Rückgabecode vorn */
function stripRetcodePlain(p: Buffer): Buffer {
  if (p.length >= 4 && p[0] === 0 && p[1] === 0 && p[2] === 0 && p[3] !== 0x7b) return p.subarray(4);
  return p;
}

function stripVersionHeader(p: Buffer): Buffer {
  return p.length >= 15 && p[0] === 0x33 && p[1] === 0x2e ? p.subarray(15) : p;
}

/** JSON aus einer Antwort, egal ob {dps} oder {data: {dps}} */
export function dpsOf(text: string): Dps | null {
  try {
    const j = JSON.parse(text) as { dps?: Dps; data?: { dps?: Dps } };
    return j.dps ?? j.data?.dps ?? null;
  } catch {
    return null;
  }
}

// ---------- Verbindung ----------

export interface TuyaDeviceConfig {
  host: string;
  id: string;
  /** Geräteschlüssel, 16 Zeichen */
  key: string;
  version: TuyaVersion;
  port?: number;
}

const TIMEOUT_MS = 4_000;

/** Eine Verbindung: öffnen, ggf. Sitzungsschlüssel aushandeln, Befehle senden, schließen. */
export class TuyaConnection {
  private cfg: TuyaDeviceConfig;
  private socket: Socket | null = null;
  private buf = Buffer.alloc(0);
  private waiting: ((f: Frame | Error) => void) | null = null;
  private queue: Frame[] = [];
  private seq = 1;
  private localKey: Buffer;
  /** Sitzungsschlüssel (3.4/3.5) */
  private key: Buffer;
  private failure: Error | null = null;

  constructor(cfg: TuyaDeviceConfig) {
    if (Buffer.byteLength(cfg.key) !== 16) throw new TuyaError('Der Geräteschlüssel muss 16 Zeichen lang sein.');
    this.cfg = cfg;
    this.localKey = Buffer.from(cfg.key, 'utf8');
    this.key = this.localKey;
  }

  private keys() {
    const v = this.cfg.version;
    if (v === '3.5') return { hmacKey: null, gcmKey: this.key };
    if (v === '3.4') return { hmacKey: this.key, gcmKey: null };
    return { hmacKey: null, gcmKey: null };
  }

  async open(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const s = new Socket();
      this.socket = s;
      s.setTimeout(TIMEOUT_MS);
      s.once('connect', () => resolve());
      s.once('timeout', () => {
        const err = new TuyaError(`Gerät ${this.cfg.host} antwortet nicht.`);
        this.fail(err);
        reject(err);
      });
      s.once('error', (e) => {
        const err = new TuyaError(`Gerät ${this.cfg.host} ist nicht erreichbar (${(e as NodeJS.ErrnoException).code ?? 'Fehler'}).`);
        this.fail(err);
        reject(err);
      });
      s.on('close', () => this.fail(new TuyaError(`Gerät ${this.cfg.host} hat die Verbindung beendet – stimmen Schlüssel und Version?`)));
      s.on('data', (d: Buffer) => this.onData(d));
      s.connect(this.cfg.port ?? 6668, this.cfg.host);
    });
    if (this.cfg.version !== '3.3') await this.negotiate();
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
  }

  private fail(err: Error): void {
    this.failure ??= err;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w(err);
    }
  }

  private onData(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d]);
    try {
      const { frames, rest } = unpackFrames(this.buf, this.keys());
      this.buf = Buffer.from(rest);
      for (const f of frames) {
        if (this.waiting) {
          const w = this.waiting;
          this.waiting = null;
          w(f);
        } else this.queue.push(f);
      }
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
      this.close();
    }
  }

  /** Nächster Rahmen vom Gerät (oder Zeitüberschreitung) */
  private next(timeoutMs = TIMEOUT_MS): Promise<Frame> {
    if (this.queue.length) return Promise.resolve(this.queue.shift()!);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<Frame>((resolve, reject) => {
      const t = setTimeout(() => {
        this.waiting = null;
        reject(new TuyaError(`Gerät ${this.cfg.host} antwortet nicht.`));
      }, timeoutMs);
      this.waiting = (f) => {
        clearTimeout(t);
        if (f instanceof Error) reject(f);
        else resolve(f);
      };
    });
  }

  private write(cmd: number, plain: Buffer): void {
    if (!this.socket) throw new TuyaError('Keine Verbindung.');
    const v = this.cfg.version;
    const seq = this.seq++;
    let frame: Buffer;
    if (v === '3.5') {
      const body = !NO_HEADER.has(cmd) ? Buffer.concat([versionHeader(v), plain]) : plain;
      frame = pack6699(seq, cmd, body, this.key);
    } else if (v === '3.4') {
      const body = !NO_HEADER.has(cmd) ? Buffer.concat([versionHeader(v), plain]) : plain;
      frame = pack55AA(seq, cmd, ecbEncrypt(this.key, body), this.key);
    } else {
      const enc = ecbEncrypt(this.key, plain);
      frame = pack55AA(seq, cmd, NO_HEADER.has(cmd) ? enc : Buffer.concat([versionHeader(v), enc]), null);
    }
    this.socket.write(frame);
  }

  /** Inhalt eines Rahmens als Klartext */
  decode(f: Frame): Buffer {
    const v = this.cfg.version;
    if (v === '3.5') return stripVersionHeader(stripRetcodePlain(f.payload));
    let p = stripRetcode(f.payload);
    if (!p.length) return p;
    if (v === '3.3') p = stripVersionHeader(p);
    const plain = ecbDecrypt(this.key, p);
    return stripVersionHeader(plain);
  }

  /** 3.4/3.5: Sitzungsschlüssel aushandeln */
  private async negotiate(): Promise<void> {
    const v = this.cfg.version;
    const localNonce = randomBytes(16);
    // 3.4: mit dem Geräteschlüssel verschlüsselt (ECB), 3.5: im GCM-Rahmen
    this.write(CMD.SESS_KEY_NEG_START, localNonce);
    const resp = await this.next();
    if (resp.cmd !== CMD.SESS_KEY_NEG_RESP) throw new TuyaError('Gerät hat die Anmeldung nicht beantwortet.');
    const plain = v === '3.5' ? stripRetcodePlain(resp.payload) : ecbDecrypt(this.localKey, stripRetcode(resp.payload));
    const remoteNonce = plain.subarray(0, 16);
    const check = plain.subarray(16, 48);
    if (!hmac(this.localKey, localNonce).equals(check)) throw new TuyaError('Geräteschlüssel passt nicht.');
    this.write(CMD.SESS_KEY_NEG_FINISH, hmac(this.localKey, remoteNonce));
    const xored = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) xored[i] = localNonce[i] ^ remoteNonce[i];
    this.key = v === '3.5' ? gcmEncrypt(this.localKey, localNonce.subarray(0, 12), xored).ct : ecbEncrypt(this.localKey, xored, false);
  }

  private payload(kind: 'query' | 'control', dps?: Dps): { cmd: number; body: Buffer } {
    const id = this.cfg.id;
    const t = Math.floor(Date.now() / 1000);
    if (this.cfg.version === '3.3') {
      if (kind === 'query') return { cmd: CMD.DP_QUERY, body: Buffer.from(JSON.stringify({ gwId: id, devId: id, uid: id, t: String(t) })) };
      return { cmd: CMD.CONTROL, body: Buffer.from(JSON.stringify({ devId: id, uid: id, t: String(t), dps })) };
    }
    if (kind === 'query') return { cmd: CMD.DP_QUERY_NEW, body: Buffer.from('{}') };
    return { cmd: CMD.CONTROL_NEW, body: Buffer.from(JSON.stringify({ protocol: 5, t, data: { dps } })) };
  }

  /** Warten, bis eine Antwort mit Datenpunkten kommt (Quittungen ohne Inhalt überspringen) */
  private async awaitDps(timeoutMs: number): Promise<Dps | null> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      let f: Frame;
      try {
        f = await this.next(Math.max(50, until - Date.now()));
      } catch (err) {
        if (err instanceof TuyaError && err.message.includes('antwortet nicht')) return null;
        throw err;
      }
      if (f.cmd === CMD.HEART_BEAT) continue;
      const text = this.decode(f).toString('utf8');
      if (text.includes('data format error') || text.includes('json obj data unvalid'))
        throw new TuyaError('Gerät versteht die Anfrage nicht – andere Protokollversion?');
      const dps = dpsOf(text);
      if (dps) return dps;
    }
    return null;
  }

  async query(): Promise<Dps> {
    const { cmd, body } = this.payload('query');
    this.write(cmd, body);
    const dps = await this.awaitDps(TIMEOUT_MS);
    if (!dps) throw new TuyaError(`Gerät ${this.cfg.host} liefert keinen Status.`);
    return dps;
  }

  async control(dps: Dps): Promise<void> {
    const { cmd, body } = this.payload('control', dps);
    this.write(cmd, body);
    // Quittung/Status abwarten, aber nicht darauf bestehen (manche Geräte melden nur kurz)
    await this.awaitDps(1_500).catch(() => null);
  }
}

async function withConnection<T>(cfg: TuyaDeviceConfig, fn: (c: TuyaConnection) => Promise<T>): Promise<T> {
  const c = new TuyaConnection(cfg);
  try {
    await c.open();
    return await fn(c);
  } finally {
    c.close();
  }
}

export const tuyaStatus = (cfg: TuyaDeviceConfig) => withConnection(cfg, (c) => c.query());
export const tuyaSet = (cfg: TuyaDeviceConfig, dps: Dps) => withConnection(cfg, (c) => c.control(dps));

/** Version herausfinden: der Reihe nach probieren, die erste mit gültigem Status gewinnt. */
export async function tuyaDetect(cfg: Omit<TuyaDeviceConfig, 'version'>): Promise<{ version: TuyaVersion; dps: Dps }> {
  let lastError: unknown = null;
  for (const version of TUYA_VERSIONS) {
    try {
      return { version, dps: await tuyaStatus({ ...cfg, version }) };
    } catch (err) {
      lastError = err;
      // Nicht erreichbar → andere Versionen helfen auch nicht
      if (err instanceof TuyaError && err.message.includes('nicht erreichbar')) break;
    }
  }
  throw lastError instanceof TuyaError ? lastError : new TuyaError(`Gerät ${cfg.host} antwortet nicht.`);
}

/** Schalter (bool) und Leistung (W) aus den Datenpunkten; Steckdosen: 1 = an/aus, 19 = Leistung in 0,1 W */
export function tuyaSwitches(dps: Dps): { id: number; on: boolean }[] {
  return Object.entries(dps)
    .filter(([k, v]) => /^\d+$/.test(k) && Number(k) <= 10 && typeof v === 'boolean')
    .map(([k, v]) => ({ id: Number(k), on: v as boolean }))
    .sort((a, b) => a.id - b.id);
}

export function tuyaPower(dps: Dps): number | null {
  const p = dps['19'];
  return typeof p === 'number' ? p / 10 : null;
}

// ---------- Suche im Heimnetz ----------

/** Ist an dieser Adresse der Tuya-Port offen? (kurzer TCP-Verbindungsversuch) */
function portOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = new Socket();
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
    s.connect(port, host);
  });
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/**
 * Steckdose im Heimnetz finden: alle Adressen mit offenem Tuya-Port suchen, dann bei jeder den Geräteschlüssel
 * probieren – nur die richtige Steckdose antwortet mit gültigem Status. Kommt ohne Rundruf aus (Docker-Bridge geht).
 */
export async function tuyaFind(
  hosts: string[],
  cfg: { id: string; key: string; port?: number },
): Promise<{ host: string; version: TuyaVersion; dps: Dps } | null> {
  const port = cfg.port ?? 6668;
  const open = (await mapLimit(hosts, 64, async (h) => ((await portOpen(h, port, 800)) ? h : null))).filter((h): h is string => h !== null);
  const found = await mapLimit(open, 8, async (host) => {
    try {
      return { host, ...(await tuyaDetect({ host, id: cfg.id, key: cfg.key, port: cfg.port })) };
    } catch {
      return null;
    }
  });
  return found.find((f) => f !== null) ?? null;
}
