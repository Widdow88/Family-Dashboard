import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionUser } from '../auth/auth.ts';

/** Fehler mit HTTP-Status und deutscher Meldung für die Oberfläche. */
export class HttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const notFound = (what = 'Eintrag') => new HttpError(404, `${what} nicht gefunden.`);
export const badRequest = (message: string) => new HttpError(400, message);

/** Wirft 401, wenn niemand angemeldet ist. */
export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'Bitte zuerst anmelden.');
  return req.user;
}

export function requireAdmin(req: FastifyRequest): SessionUser {
  const user = requireUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'Nur Eltern (Admins) dürfen das.');
  return user;
}

export function parseId(value: unknown): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw notFound();
  return id;
}

export function noContent(reply: FastifyReply): FastifyReply {
  return reply.code(204).send();
}

/** Liest einen Cookie aus dem Header. */
export function readCookie(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

export function setCookie(reply: FastifyReply, name: string, value: string, maxAgeSeconds: number, secure = false): void {
  reply.header(
    'Set-Cookie',
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`,
  );
}

/**
 * Kommt die Anfrage von unterwegs? Im Heimnetz ruft der Browser das Dashboard direkt auf; von außen
 * kommt alles über den Reverse-Proxy (Nginx Proxy Manager), der X-Forwarded-For/X-Real-IP setzt und
 * die öffentliche Adresse als Host weitergibt. Wer im Heimnetz solche Kopfzeilen fälscht, sperrt sich nur selbst aus.
 */
export function isRemoteRequest(req: FastifyRequest, publicHost: string | null): boolean {
  const h = req.headers;
  if (h['x-forwarded-for'] || h['x-real-ip'] || h.forwarded) return true;
  const host = String(h.host ?? '').toLowerCase().replace(/:\d+$/, '');
  return publicHost !== null && host === publicHost;
}

/** Absender für Sperren: vom Proxy gesetzte X-Real-IP (nicht fälschbar), sonst die Verbindung */
export function clientIp(req: FastifyRequest): string {
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real) return real;
  const fwd = req.headers['x-forwarded-for'];
  // Letzter Eintrag stammt vom eigenen Proxy, frühere kann der Absender selbst mitschicken
  if (typeof fwd === 'string' && fwd) return fwd.split(',').pop()!.trim();
  return req.socket.remoteAddress ?? '';
}

/** Lief die Anfrage beim Absender über https (am Proxy)? */
export function isHttps(req: FastifyRequest): boolean {
  return String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https' || req.protocol === 'https';
}
