import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { cookieFrom, testApp, withFamily } from './helpers.ts';
import { deviceLabel, normalizeCode } from '../server/auth/remote.ts';
import { encryptPayload, validSubscription } from '../server/notifications/webpush.ts';
import { publicUrl } from '../server/config.ts';

const PUBLIC = 'https://familie.example.org';
/** So kommt eine Anfrage von unterwegs beim Dashboard an (über Nginx Proxy Manager) */
const viaProxy = (ip = '203.0.113.7', extra: Record<string, string> = {}) => ({
  host: 'familie.example.org',
  'x-forwarded-for': ip,
  'x-real-ip': ip,
  'x-forwarded-proto': 'https',
  ...extra,
});

let cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function app(opts: Parameters<typeof testApp>[0] = {}) {
  const t = await testApp({ ...opts, env: { PUBLIC_URL: 'familie.example.org', ...opts.env } });
  cleanup.push(t.close);
  return t;
}

describe('Unterwegs-Zugang', () => {
  it('zuhause: lesen ohne Anmeldung wie bisher', async () => {
    const t = await app();
    await withFamily(t);
    expect((await t.app.inject({ method: 'GET', url: '/api/dashboard' })).statusCode).toBe(200);
    const state = (await t.app.inject({ method: 'GET', url: '/api/auth/state' })).json();
    expect(state.remote).toBe(false);
    expect(state.users).toHaveLength(2);
    expect(state.publicUrl).toBe(PUBLIC);
  });

  it('von unterwegs ohne freigeschaltetes Gerät: keine Daten, keine Namen, keine PIN-Anmeldung', async () => {
    const t = await app();
    const { lenaId } = await withFamily(t);
    for (const url of ['/api/dashboard', '/api/modules/todos', '/api/events', '/api/users', '/api/audit', '/api/doorbell/1.jpg', '/api/photos/next']) {
      const res = await t.app.inject({ method: 'GET', url, headers: viaProxy() });
      expect(res.statusCode, url).toBe(401);
      expect(res.json().error).toBe('Dieses Gerät ist für unterwegs nicht freigeschaltet.');
    }
    const state = (await t.app.inject({ method: 'GET', url: '/api/auth/state', headers: viaProxy() })).json();
    expect(state).toMatchObject({ remote: true, user: null, users: [], needsSetup: false });

    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: viaProxy(), payload: { userId: lenaId, pin: '4321' } });
    expect(login.statusCode).toBe(401); // gar nicht erst bis zur PIN-Prüfung
    expect(login.headers['set-cookie']).toBeUndefined();
    expect((await t.app.inject({ method: 'GET', url: '/api/health', headers: viaProxy() })).statusCode).toBe(200);
  });

  it('auch nur über den Host-Namen (ohne Proxy-Kopfzeilen) gilt als unterwegs; Einrichtung geht nur zuhause', async () => {
    const t = await app();
    expect((await t.app.inject({ method: 'GET', url: '/api/dashboard', headers: { host: 'familie.example.org' } })).statusCode).toBe(401);
    const setup = await t.app.inject({ method: 'POST', url: '/api/auth/setup', headers: viaProxy(), payload: { name: 'Mallory', pin: '0000' } });
    expect(setup.statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/state' })).json().needsSetup).toBe(true);
  });

  it('Code erzeugen → von unterwegs einlösen → angemeldet (sicheres Cookie); Code nur einmal nutzbar', async () => {
    const t = await app();
    const { lena } = await withFamily(t);
    const code = (await t.app.inject({ method: 'POST', url: '/api/remote/codes', headers: { cookie: lena } })).json();
    expect(code.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(code.url).toBe(`${PUBLIC}/#/unterwegs?code=${code.code.replace('-', '')}`);

    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const redeem = await t.app.inject({
      method: 'POST',
      url: '/api/remote/redeem',
      headers: viaProxy(undefined, { 'user-agent': ua }),
      payload: { code: code.code.toLowerCase() },
    });
    expect(redeem.statusCode).toBe(200);
    expect(String(redeem.headers['set-cookie'])).toContain('; Secure');
    const phone = cookieFrom(redeem);

    const dash = await t.app.inject({ method: 'GET', url: '/api/dashboard', headers: { ...viaProxy(), cookie: phone } });
    expect(dash.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/state', headers: { ...viaProxy(), cookie: phone } })).json().user.name).toBe('Lena');

    const again = await t.app.inject({ method: 'POST', url: '/api/remote/redeem', headers: viaProxy(), payload: { code: code.code } });
    expect(again.statusCode).toBe(401);

    // Gerät erscheint in der Liste und lässt sich sperren
    const devices = (await t.app.inject({ method: 'GET', url: '/api/remote/devices', headers: { cookie: lena } })).json();
    expect(devices).toEqual([expect.objectContaining({ userName: 'Lena', device: 'iPhone · Safari' })]);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/remote/devices/${devices[0].id}`, headers: { cookie: lena } })).statusCode).toBe(204);
    expect((await t.app.inject({ method: 'GET', url: '/api/dashboard', headers: { ...viaProxy(), cookie: phone } })).statusCode).toBe(401);
  });

  it('abgelaufene Codes gelten nicht; Mitglieder dürfen fremde Geräte nicht sperren', async () => {
    const t = await app();
    const { anna, lena } = await withFamily(t);
    const code = (await t.app.inject({ method: 'POST', url: '/api/remote/codes', headers: { cookie: anna } })).json();
    t.setNow(new Date('2026-12-20T10:10:01Z'));
    expect((await t.app.inject({ method: 'POST', url: '/api/remote/redeem', headers: viaProxy(), payload: { code: code.code } })).statusCode).toBe(401);

    const fresh = (await t.app.inject({ method: 'POST', url: '/api/remote/codes', headers: { cookie: anna } })).json();
    expect((await t.app.inject({ method: 'POST', url: '/api/remote/redeem', headers: viaProxy(), payload: { code: fresh.code } })).statusCode).toBe(200);
    const annaDevices = (await t.app.inject({ method: 'GET', url: '/api/remote/devices', headers: { cookie: anna } })).json();
    expect(annaDevices).toHaveLength(1);
    expect((await t.app.inject({ method: 'GET', url: '/api/remote/devices', headers: { cookie: lena } })).json()).toHaveLength(0);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/remote/devices/${annaDevices[0].id}`, headers: { cookie: lena } })).statusCode).toBe(404);
  });

  it('bremst das Raten von Codes pro Absender', async () => {
    const t = await app();
    const { anna } = await withFamily(t);
    for (let i = 0; i < 10; i++) {
      expect(
        (await t.app.inject({ method: 'POST', url: '/api/remote/redeem', headers: viaProxy('198.51.100.1'), payload: { code: 'AAAA-AAAA' } })).statusCode,
      ).toBe(401);
    }
    const code = (await t.app.inject({ method: 'POST', url: '/api/remote/codes', headers: { cookie: anna } })).json();
    // auch der richtige Code wird jetzt von diesem Absender abgewiesen …
    expect(
      (await t.app.inject({ method: 'POST', url: '/api/remote/redeem', headers: viaProxy('198.51.100.1'), payload: { code: code.code } })).statusCode,
    ).toBe(429);
    // … von einem anderen Absender klappt er
    expect(
      (await t.app.inject({ method: 'POST', url: '/api/remote/redeem', headers: viaProxy('198.51.100.2'), payload: { code: code.code } })).statusCode,
    ).toBe(200);
  });

  it('Hilfsfunktionen', () => {
    expect(normalizeCode(' abcd-efgh ')).toBe('ABCDEFGH');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(publicUrl('familie.duckdns.org/')).toBe('https://familie.duckdns.org');
    expect(publicUrl('http://192.168.178.88:8090')).toBe('http://192.168.178.88:8090');
    expect(publicUrl('')).toBe('');
  });
});

/** Gegenstück zur Verschlüsselung (wie es das Handy macht), um den Inhalt im Test zu prüfen */
function decrypt(body: Buffer, ua: ReturnType<typeof createECDH>, authSecret: Buffer): string {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const hmac = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();
  const shared = ua.computeSecret(asPublic);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const data = body.subarray(21 + idlen);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, -1).toString('utf8');
}

function phoneKeys() {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  return { ua, auth, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
}

describe('Mitteilungen in der App (Web-Push)', () => {
  it('nimmt nur Abos bekannter Push-Dienste an', () => {
    const { keys } = phoneKeys();
    expect(validSubscription({ endpoint: 'https://web.push.apple.com/QAbc', keys })).not.toBeNull();
    expect(validSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys })).not.toBeNull();
    expect(validSubscription({ endpoint: 'https://192.168.178.1/admin', keys })).toBeNull();
    expect(validSubscription({ endpoint: 'http://web.push.apple.com/x', keys })).toBeNull();
    expect(validSubscription({ endpoint: 'https://web.push.apple.com.evil.example/x', keys })).toBeNull();
    expect(validSubscription({ endpoint: 'https://web.push.apple.com/x', keys: { ...keys, auth: 'kurz' } })).toBeNull();
  });

  it('Verschlüsselung lässt sich vom Gerät entschlüsseln', () => {
    const { ua, auth, keys } = phoneKeys();
    expect(decrypt(encryptPayload(keys, Buffer.from('Hallo 👋')), ua, auth)).toBe('Hallo 👋');
  });

  it('Test-Nachricht geht verschlüsselt und signiert an das Gerät; ntfy nur, wenn eingeschaltet; abgemeldet → keine mehr', async () => {
    const pushes: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
    const ntfy: string[] = [];
    let status = 201;
    const t = await app({
      pushFetch: async (url, init) => {
        pushes.push({ url, headers: init!.headers as Record<string, string>, body: Buffer.from(init!.body as Uint8Array) });
        return new Response(null, { status });
      },
      notifyFetch: async (url) => {
        ntfy.push(url);
        return new Response('{}', { status: 200 });
      },
    });
    const { anna } = await withFamily(t);
    const code = (await t.app.inject({ method: 'POST', url: '/api/remote/codes', headers: { cookie: anna } })).json();
    const phone = cookieFrom(await t.app.inject({ method: 'POST', url: '/api/remote/redeem', headers: viaProxy(), payload: { code: code.code } }));
    const remote = { ...viaProxy(), cookie: phone };

    const settings = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: remote })).json();
    expect(settings.rules.ntfy.enabled).toBe(true);
    expect(settings.push.devices).toBe(0);

    const { ua, auth, keys } = phoneKeys();
    const bad = await t.app.inject({ method: 'POST', url: '/api/me/push', headers: remote, payload: { endpoint: 'http://evil.example/x', keys } });
    expect(bad.statusCode).toBe(400);
    const sub = await t.app.inject({ method: 'POST', url: '/api/me/push', headers: remote, payload: { endpoint: 'https://web.push.apple.com/QAbc', keys } });
    expect(sub.json().push.devices).toBe(1);

    // ntfy aus, nur noch in der App
    await t.app.inject({ method: 'PUT', url: '/api/me/notifications', headers: remote, payload: { rules: { ...settings.rules, ntfy: { enabled: false } } } });
    const test = await t.app.inject({ method: 'POST', url: '/api/me/notifications/test', headers: remote });
    expect(test.json()).toEqual({ ok: true, ntfy: false, push: 1 });
    expect(ntfy).toHaveLength(0);
    expect(pushes).toHaveLength(1);

    const p = pushes[0];
    expect(p.url).toBe('https://web.push.apple.com/QAbc');
    expect(p.headers['Content-Encoding']).toBe('aes128gcm');
    expect(JSON.parse(decrypt(p.body, ua, auth))).toMatchObject({ title: 'Familien-Dashboard', body: 'Hallo Anna, die Erinnerungen kommen an. 👍', url: '/' });
    // VAPID: gültige ES256-Signatur mit dem öffentlichen Schlüssel aus „k=“, Empfänger = Push-Dienst
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(p.headers.Authorization)!;
    const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString());
    expect(claims).toMatchObject({ aud: 'https://web.push.apple.com', sub: PUBLIC });
    const pub = Buffer.from(m[4], 'base64url');
    const key = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
      format: 'jwk',
    });
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url'))).toBe(true);
    expect(pub.toString('base64url')).toBe(settings.push.publicKey);

    // Abo verschwunden (410) → wird entfernt
    status = 410;
    await t.app.inject({ method: 'POST', url: '/api/me/notifications/test', headers: remote });
    expect((await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: remote })).json().push.devices).toBe(0);

    // neu abonniert, dann abgemeldet → Abo weg
    status = 201;
    await t.app.inject({ method: 'POST', url: '/api/me/push', headers: remote, payload: { endpoint: 'https://web.push.apple.com/QAbc', keys } });
    await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: remote });
    expect((await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } })).json().push.devices).toBe(0);
  });
});

describe('Sicherheit', () => {
  it('umgeht die Sperre für unterwegs nicht mit verschlüsselter Adresse', async () => {
    const t = await app();
    await withFamily(t);
    for (const url of ['/api/users', '/%61pi/users', '/%61pi/dashboard', '/%61pi/modules/todos', '/api/%75sers', '/api/audit']) {
      const r = await t.app.inject({ method: 'GET', url, headers: viaProxy() });
      expect([r.statusCode, url]).toEqual([401, url]);
    }
    // Erlaubtes bleibt erreichbar
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/state', headers: viaProxy() })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/%61pi/health', headers: viaProxy() })).statusCode).toBe(200);
  });

  it('lehnt fremde Namen ab (DNS-Rebinding), erlaubt Heimnetz-Namen', async () => {
    const t = await app({ env: { ALLOWED_HOSTS: 'dashboard.meinnetz.de' } });
    await withFamily(t);
    const get = (host: string) => t.app.inject({ method: 'GET', url: '/api/dashboard', headers: { host } });
    expect((await get('boese-seite.example.com')).statusCode).toBe(421);
    expect((await get('evil.com:8090')).statusCode).toBe(421);
    for (const host of ['192.168.178.88:8090', 'localhost:8080', 'tower:8090', 'tower.local', 'tower.fritz.box:8090', '[::1]:8080', 'dashboard.meinnetz.de']) {
      expect([(await get(host)).statusCode, host]).toEqual([200, host]);
    }
    // Adresse für unterwegs geht über den Proxy
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/state', headers: viaProxy() })).statusCode).toBe(200);
  });

  it('setzt Schutz-Kopfzeilen', async () => {
    const t = await app();
    const r = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['cache-control']).toBe('no-store');
  });
});
