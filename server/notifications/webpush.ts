import { createECDH, type ECDH, createCipheriv, createHmac, generateKeyPairSync, createPrivateKey, randomBytes, sign, type KeyObject } from 'node:crypto';

/**
 * Web-Push ohne fremde Bibliothek: Verschlüsselung nach RFC 8291 (aes128gcm) und Absender-Kennung
 * nach RFC 8292 (VAPID). Damit kommen Mitteilungen direkt in der Dashboard-App an (iPhone ab iOS 16.4
 * als App auf dem Home-Bildschirm, Android/Desktop im Browser) – nur über HTTPS.
 */

export interface PushSubscription {
  endpoint: string;
  /** Öffentlicher Schlüssel des Geräts (base64url, 65 Byte unkomprimierter P-256-Punkt) */
  p256dh: string;
  /** Gemeinsames Geheimnis des Geräts (base64url, 16 Byte) */
  auth: string;
}

export interface VapidKeys {
  /** base64url, 65 Byte – geht an den Browser (applicationServerKey) */
  publicKey: string;
  /** JWK als JSON – bleibt im Server */
  privateJwk: string;
}

const b64u = (buf: Buffer) => buf.toString('base64url');
const fromB64u = (s: string) => Buffer.from(s, 'base64url');

export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), fromB64u(jwk.x!), fromB64u(jwk.y!)]);
  return { publicKey: b64u(pub), privateJwk: JSON.stringify(jwk) };
}

/** Nur Push-Dienste der großen Anbieter – der Server schickt nichts an beliebige Adressen. */
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export function validSubscription(body: unknown): PushSubscription | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const keys = (b.keys ?? {}) as Record<string, unknown>;
  if (typeof b.endpoint !== 'string' || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  let url: URL;
  try {
    url = new URL(b.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !PUSH_HOSTS.some((h) => h.test(url.hostname)) || b.endpoint.length > 1000) return null;
  if (fromB64u(keys.p256dh).length !== 65 || fromB64u(keys.auth).length !== 16) return null;
  return { endpoint: b.endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();

/**
 * Verschlüsselt den Inhalt für ein Gerät (ein einzelner Datensatz, RFC 8188/8291).
 * `salt` und `serverKey` nur für Tests vorgeben.
 */
export function encryptPayload(sub: Pick<PushSubscription, 'p256dh' | 'auth'>, payload: Buffer, salt = randomBytes(16), serverKey?: ECDH): Buffer {
  if (!serverKey) {
    serverKey = createECDH('prime256v1');
    serverKey.generateKeys();
  }
  const uaPublic = fromB64u(sub.p256dh);
  const authSecret = fromB64u(sub.auth);
  const asPublic = serverKey.getPublicKey();
  const shared = serverKey.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, encrypted]);
}

/** Authorization-Kopfzeile „vapid t=<JWT>, k=<Schlüssel>“ für den Push-Dienst des Geräts */
export function vapidHeader(endpoint: string, keys: VapidKeys, subject: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const key: KeyObject = createPrivateKey({ key: JSON.parse(keys.privateJwk), format: 'jwk' });
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: subject })));
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

export type PushFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface PushContent {
  title: string;
  body: string;
  /** Gleiche Kennung ersetzt die vorige Mitteilung (z. B. „doorbell“) */
  tag?: string;
  /** Wohin ein Tippen auf die Mitteilung führt (Pfad im Dashboard) */
  url?: string;
  /** Bild (Pfad im Dashboard), zeigen Android/Desktop an */
  image?: string;
}

/**
 * Schickt eine Mitteilung an ein Gerät. Ergebnis „gone“: Abo existiert nicht mehr (abbestellt,
 * App gelöscht) und kann entfernt werden.
 */
export async function sendPush(
  fetchFn: PushFetch,
  sub: PushSubscription,
  content: PushContent,
  keys: VapidKeys,
  subject: string,
  urgent = false,
): Promise<'ok' | 'gone'> {
  const body = encryptPayload(sub, Buffer.from(JSON.stringify(content)));
  const res = await fetchFn(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidHeader(sub.endpoint, keys, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: urgent ? 'high' : 'normal',
      ...(content.tag ? { Topic: content.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'dashboard' } : {}),
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404 || res.status === 410) return 'gone';
  if (!res.ok) {
    // Apple/Google nennen den Grund im Text (z. B. {"reason":"BadJwtToken"}) – kurz mitloggen, enthält keine Geheimnisse
    const reason = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`Push-Dienst antwortet mit HTTP ${res.status}${reason ? `: ${reason}` : ''}`);
  }
  return 'ok';
}
