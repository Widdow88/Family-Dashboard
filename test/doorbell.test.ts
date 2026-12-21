import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TwoNClient, digestHeader, isRing, parseChallenge, pickResolution } from '../server/modules/doorbell/twon.ts';
import { doorbellModule } from '../server/modules/doorbell/index.ts';
import { SnapshotCamera, reolinkBases } from '../server/modules/doorbell/camera.ts';
import { doorbellMessage, parseRules } from '../server/notifications/index.ts';
import { doorbellUrl } from '../server/config.ts';
import { testApp, withFamily } from './helpers.ts';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
/** Kleinstes gültiges JPEG-ähnliches Bild (Inhalt egal, nur Typ und Größe zählen) */
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7), Buffer.from([0xff, 0xd9])]);

/**
 * Nachgebaute 2N-Klingel: Digest-Anmeldung (wie ab Werk), Ereignis-Abo mit Long-Polling, Kamera.
 * `ring()` legt ein KeyPressed-Ereignis in die Warteschlange.
 */
function fake2N(opts: { scheme?: 'digest' | 'basic'; user?: string; password?: string } = {}) {
  const scheme = opts.scheme ?? 'digest';
  const user = opts.user ?? 'dashboard';
  const password = opts.password ?? 'geheim';
  const realm = 'HTTP API';
  const nonce = 'abc123';
  const queue: object[] = [];
  const waiting: (() => void)[] = [];
  const calls: string[] = [];
  let subscribed = 0;

  const authorized = (header: string | undefined, uri: string): boolean => {
    if (!header) return false;
    if (scheme === 'basic') return header === `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
    const p = parseChallenge(header)?.params ?? {};
    if (p.username !== user || p.uri !== uri || p.nonce !== nonce) return false;
    const ha1 = md5(`${user}:${realm}:${password}`);
    const ha2 = md5(`GET:${uri}`);
    return p.response === md5(`${ha1}:${nonce}:${p.nc}:${p.cnonce}:${p.qop}:${ha2}`);
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    if (!authorized(req.headers.authorization, req.url!)) {
      res.writeHead(401, {
        'WWW-Authenticate': scheme === 'digest' ? `Digest realm="${realm}", nonce="${nonce}", qop="auth", algorithm=MD5` : `Basic realm="${realm}"`,
      });
      return res.end();
    }
    calls.push(url.pathname);
    const json = (result: object) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, result }));
    };
    switch (url.pathname) {
      case '/api/log/caps':
        return json({ events: ['KeyPressed', 'CallStateChanged', 'CodeEntered'] });
      case '/api/log/subscribe':
        subscribed++;
        expect(url.searchParams.get('filter')).toBe('KeyPressed,CallStateChanged');
        return json({ id: 7 });
      case '/api/log/pull': {
        const send = () => json({ events: queue.splice(0) });
        if (queue.length) return send();
        const timer = setTimeout(send, Math.min(Number(url.searchParams.get('timeout')) * 1000, 300));
        waiting.push(() => {
          clearTimeout(timer);
          send();
        });
        return;
      }
      case '/api/log/unsubscribe':
        return json({});
      case '/api/camera/caps':
        return json({
          jpegResolution: [
            { width: 320, height: 240 },
            { width: 1280, height: 960 },
            { width: 640, height: 480 },
          ],
          sources: [{ source: 'internal' }],
        });
      case '/api/camera/snapshot':
        expect(url.searchParams.get('width')).toBe('1280');
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return res.end(JPEG);
      default:
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: { code: 2, description: 'invalid request path' } }));
    }
  });

  return {
    server,
    calls,
    get subscribed() {
      return subscribed;
    },
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    ring(event: object = { id: 1, utcTime: 1, event: 'KeyPressed', params: { key: '%1' } }) {
      queue.push(event);
      waiting.splice(0).forEach((w) => w());
    },
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

/** Bild der eigenen Kamera (anders als das der Klingel, damit man die Quelle unterscheiden kann) */
const REOLINK_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 9), Buffer.from([0xff, 0xd9])]);

/** Nachgebaute Reolink-Kamera: Snap mit Zugangsdaten als Parameter, Fehler als JSON wie im Original */
function fakeReolink(user = 'zuschauer', password = 'g&h #1', opts: { tokenOnly?: boolean } = {}) {
  let snaps = 0;
  let logins = 0;
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const fail = (detail: string, rspCode: number) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(JSON.stringify([{ cmd: url.searchParams.get('cmd'), code: 1, error: { detail, rspCode } }]));
    };
    if (url.pathname === '/cgi-bin/api.cgi' && url.searchParams.get('cmd') === 'Login' && req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      const u = JSON.parse(raw)[0]?.param?.User ?? {};
      if (u.userName !== user || u.password !== password) return fail('login failed', -7);
      logins++;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(JSON.stringify([{ cmd: 'Login', code: 0, value: { Token: { leaseTime: 3600, name: 'tok123' } } }]));
    }
    if (url.pathname !== '/cgi-bin/api.cgi' || url.searchParams.get('cmd') !== 'Snap') {
      res.writeHead(404);
      return res.end();
    }
    if (url.searchParams.get('token')) {
      if (url.searchParams.get('token') !== 'tok123') return fail('please login first', -6);
    } else if (opts.tokenOnly || url.searchParams.get('user') !== user || url.searchParams.get('password') !== password) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(JSON.stringify([{ cmd: 'Snap', code: 1, error: { detail: 'invalid user', rspCode: -27 } }]));
    }
    snaps++;
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    res.end(REOLINK_JPEG);
  });
  return {
    get snaps() {
      return snaps;
    },
    get logins() {
      return logins;
    },
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return `127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

const waitFor = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Zeitüberschreitung beim Warten');
    await new Promise((r) => setTimeout(r, 20));
  }
};

let cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

describe('2N-Schnittstelle', () => {
  it('erkennt Klingeltasten, aber keine Ziffern der Tastatur', () => {
    expect(isRing({ event: 'KeyPressed', params: { key: '%1' } })).toBe(true);
    expect(isRing({ event: 'KeyPressed', params: { key: '%12' } })).toBe(true);
    expect(isRing({ event: 'KeyPressed', params: { key: '5' } })).toBe(false);
    expect(isRing({ event: 'KeyPressed', params: { key: '#' } })).toBe(false);
    expect(isRing({ event: 'CallStateChanged', params: { direction: 'outgoing', state: 'ringing' } })).toBe(true);
    expect(isRing({ event: 'CallStateChanged', params: { direction: 'incoming', state: 'ringing' } })).toBe(false);
    expect(isRing({ event: 'CallStateChanged', params: { direction: 'outgoing', state: 'terminated' } })).toBe(false);
    // neuere Firmware: Rufsitzung
    expect(isRing({ event: 'CallSessionStateChanged', params: { originator: 'button', state: 'ringing' } })).toBe(true);
    expect(isRing({ event: 'CallSessionStateChanged', params: { originator: 'incoming', state: 'ringing' } })).toBe(false);
    expect(isRing({ event: 'CallSessionStateChanged', params: { originator: 'button', state: 'connected' } })).toBe(false);
  });

  it('wählt die größte Auflösung bis 1280 px', () => {
    expect(pickResolution({ resolutions: [{ width: 160, height: 120 }, { width: 1280, height: 960 }, { width: 1920, height: 1080 }], sources: [] })).toEqual({ width: 1280, height: 960 });
    expect(pickResolution({ resolutions: [], sources: [] })).toEqual({ width: 640, height: 480 });
  });

  it('baut Digest-Antworten nach RFC 7616 (Beispiel aus RFC 2617)', () => {
    const header = digestHeader(
      { realm: 'testrealm@host.com', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093', qop: 'auth,auth-int', opaque: '5ccc069c403ebaf9f0171e9517f40e41' },
      'Mufasa',
      'Circle Of Life',
      '/dir/index.html',
      1,
      '0a4f113b',
    );
    expect(header).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(header).toContain('nc=00000001');
  });

  it('meldet sich per Digest an und holt das Kamerabild', async () => {
    const dev = fake2N();
    const url = await dev.start();
    cleanup.push(dev.close);
    const client = new TwoNClient(url, 'dashboard', 'geheim');
    const caps = await client.cameraCaps();
    expect(caps.sources).toEqual(['internal']);
    expect((await client.snapshot(1280, 960, 'internal')).equals(JPEG)).toBe(true);
  });

  it('meldet sich auch per Basic an', async () => {
    const dev = fake2N({ scheme: 'basic' });
    const url = await dev.start();
    cleanup.push(dev.close);
    const client = new TwoNClient(url, 'dashboard', 'geheim');
    expect(await client.logCaps()).toContain('KeyPressed');
  });

  it('sagt klar, wenn das Passwort falsch ist', async () => {
    const dev = fake2N();
    const url = await dev.start();
    cleanup.push(dev.close);
    const client = new TwoNClient(url, 'dashboard', 'falsch');
    await expect(client.subscribe(['KeyPressed'])).rejects.toThrow(/Anmeldung an der Türklingel fehlgeschlagen/);
  });

  it('ergänzt https:// bei der Adresse', () => {
    expect(doorbellUrl('192.168.178.60')).toBe('https://192.168.178.60');
    expect(doorbellUrl('http://192.168.178.60/')).toBe('http://192.168.178.60');
    expect(doorbellUrl('')).toBe('');
  });
});

describe('Eigene Kamera (Reolink)', () => {
  it('holt ein Standbild, auch mit Sonderzeichen im Passwort', async () => {
    const cam = fakeReolink();
    const host = await cam.start();
    cleanup.push(cam.close);
    const photo = await new SnapshotCamera({ host, user: 'zuschauer', password: 'g&h #1' }).snapshot();
    expect(photo.equals(REOLINK_JPEG)).toBe(true);
  });

  it('nimmt die Kamera Benutzer/Passwort in der Adresse nicht an: Anmeldung per Token', async () => {
    const cam = fakeReolink('zuschauer', 'g&h #1', { tokenOnly: true });
    const host = await cam.start();
    cleanup.push(cam.close);
    const camera = new SnapshotCamera({ host, user: 'zuschauer', password: 'g&h #1' });
    expect((await camera.snapshot()).equals(REOLINK_JPEG)).toBe(true);
    expect((await camera.snapshot()).equals(REOLINK_JPEG)).toBe(true);
    expect(cam.logins).toBe(1); // Token wird wiederverwendet
    expect(cam.snaps).toBe(2);
  });

  it('sagt klar, wenn das Passwort falsch ist – ohne Passwort in der Meldung', async () => {
    const cam = fakeReolink();
    const host = await cam.start();
    cleanup.push(cam.close);
    const err = await new SnapshotCamera({ host, user: 'zuschauer', password: 'falsch123' }).snapshot().catch((e: Error) => e);
    expect((err as Error).message).toBe('Anmeldung an der Kamera fehlgeschlagen (Benutzer oder Passwort falsch?).');
  });

  it('meldet eine nicht erreichbare Kamera ohne Passwort in der Meldung', async () => {
    const cam = fakeReolink();
    const host = await cam.start();
    await cam.close();
    const err = (await new SnapshotCamera({ host, user: 'zuschauer', password: 'geheim42' }).snapshot().catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/^Kamera ist nicht erreichbar/);
    expect(err.message).not.toContain('geheim42');
  });

  it('probiert ohne Schema erst http, dann https', () => {
    expect(reolinkBases('192.168.178.26')).toEqual(['http://192.168.178.26', 'https://192.168.178.26']);
    expect(reolinkBases('https://192.168.178.26/')).toEqual(['https://192.168.178.26']);
  });
});

describe('Türklingel im Dashboard', () => {
  it('ohne Zugang: Kachel „nicht eingerichtet“', async () => {
    const t = await testApp({ modules: [doorbellModule] });
    cleanup.push(t.close);
    expect(t.registry.get('doorbell')?.status).toBe('unconfigured');
  });

  it('klingeln → Bild gespeichert, Kachel aktualisiert, Nachricht mit Bild an alle mit eingeschalteter Klingel', async () => {
    const dev = fake2N();
    const url = await dev.start();
    const dataDir = mkdtempSync(join(tmpdir(), 'fd-doorbell-'));
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
    cleanup.push(dev.close);

    const sent: { url: string; method?: string; body: unknown }[] = [];
    const t = await testApp({
      modules: [doorbellModule],
      env: { DATA_DIR: dataDir, DOORBELL_HOST: url, DOORBELL_USER: 'dashboard', DOORBELL_PASSWORD: 'geheim' },
      notifyFetch: async (u, init) => {
        sent.push({ url: u, method: init?.method, body: init?.body });
        return new Response('{}', { status: 200 });
      },
    });
    cleanup.unshift(t.close); // App vor dem Gerät beenden
    const { anna, lena } = await withFamily(t);

    // Anna schaltet die Klingel ein, Lena nicht
    const settings = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } })).json();
    expect(settings.doorbell).toBe(true);
    await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: lena } });
    const put = await t.app.inject({
      method: 'PUT',
      url: '/api/me/notifications',
      headers: { cookie: anna },
      payload: { rules: { ...settings.rules, doorbell: { enabled: true } } },
    });
    expect(put.json().rules.doorbell.enabled).toBe(true);

    await waitFor(() => dev.subscribed === 1);
    dev.ring();
    // Taste + Anruf direkt danach zählen als ein Klingeln
    dev.ring({ id: 2, utcTime: 1, event: 'CallStateChanged', params: { direction: 'outgoing', state: 'ringing', session: 3 } });
    await waitFor(() => sent.length >= 1);
    await new Promise((r) => setTimeout(r, 300));

    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].url).toContain(`/${settings.topic}?`);
    expect(decodeURIComponent(sent[0].url)).toContain('title=Es+klingelt+an+der+Haustür');
    expect(sent[0].url).toContain('filename=haustuer.jpg');
    expect(Buffer.from(sent[0].body as Uint8Array).equals(JPEG)).toBe(true);

    const state = (await t.app.inject({ method: 'GET', url: '/api/modules/doorbell' })).json();
    expect(state.status).toBe('ok');
    expect(state.data.rings).toHaveLength(1);
    const ring = state.data.rings[0];
    expect(ring.photo).toBe(true);
    const img = await t.app.inject({ method: 'GET', url: `/api/doorbell/${ring.id}.jpg` });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(img.rawPayload.equals(JPEG)).toBe(true);
    expect((await t.app.inject({ method: 'GET', url: '/api/doorbell/999.jpg' })).statusCode).toBe(404);
  });

  it('mit eigener Kamera: Bild kommt von der Kamera, nicht von der Klingel', async () => {
    const dev = fake2N();
    const url = await dev.start();
    const cam = fakeReolink();
    const camHost = await cam.start();
    const dataDir = mkdtempSync(join(tmpdir(), 'fd-doorbell-'));
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
    cleanup.push(dev.close, cam.close);

    const sent: { url: string; body: unknown }[] = [];
    const t = await testApp({
      modules: [doorbellModule],
      env: {
        DATA_DIR: dataDir,
        DOORBELL_HOST: url,
        DOORBELL_USER: 'dashboard',
        DOORBELL_PASSWORD: 'geheim',
        DOORBELL_CAMERA_HOST: camHost,
        DOORBELL_CAMERA_USER: 'zuschauer',
        DOORBELL_CAMERA_PASSWORD: 'g&h #1',
      },
      notifyFetch: async (u, init) => {
        sent.push({ url: u, body: init?.body });
        return new Response('{}', { status: 200 });
      },
    });
    cleanup.unshift(t.close);
    const { anna } = await withFamily(t);
    const settings = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } })).json();
    await t.app.inject({
      method: 'PUT',
      url: '/api/me/notifications',
      headers: { cookie: anna },
      payload: { rules: { ...settings.rules, doorbell: { enabled: true } } },
    });

    await waitFor(() => dev.subscribed === 1);
    dev.ring();
    await waitFor(() => sent.length >= 1);

    expect(cam.snaps).toBe(1);
    expect(dev.calls).not.toContain('/api/camera/snapshot');
    expect(Buffer.from(sent[0].body as Uint8Array).equals(REOLINK_JPEG)).toBe(true);
    const ring = (await t.app.inject({ method: 'GET', url: '/api/modules/doorbell' })).json().data.rings[0];
    expect((await t.app.inject({ method: 'GET', url: `/api/doorbell/${ring.id}.jpg` })).rawPayload.equals(REOLINK_JPEG)).toBe(true);
  });

  it('Klingel-Text und Regeln', () => {
    expect(doorbellMessage(new Date('2026-12-20T13:32:00Z'), 'Europe/Berlin')).toEqual({
      title: 'Es klingelt an der Haustür',
      message: '14:32 Uhr',
      tags: ['bell'],
      priority: 4,
    });
    expect(parseRules(null).doorbell.enabled).toBe(false);
    expect(parseRules('{"doorbell":{"enabled":true}}').doorbell.enabled).toBe(true);
  });
});
