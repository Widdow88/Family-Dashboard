import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { testApp, withFamily } from './helpers.ts';
import { homeModule, useTuyaTest } from '../server/modules/home/index.ts';
import { CMD, ecbDecrypt, ecbEncrypt, pack55AA, pack6699, tuyaDetect, tuyaFind, tuyaSet, tuyaStatus, unpackFrames } from '../server/modules/home/tuya.ts';
import { signRequest } from '../server/modules/home/tuyacloud.ts';
import type { ModuleContext } from '../server/core/module.ts';
import type { TuyaVersion } from '../server/modules/home/tuya.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.shift()!();
});

const KEY = '0123456789abcdef';
const DEV_ID = 'bf1234567890abcdefgh';
const hmac = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();
const header = (v: string) => Buffer.concat([Buffer.from(v), Buffer.alloc(12)]);
const retcode = () => Buffer.alloc(4);

/**
 * Nachgebaute Tuya-Steckdose (eine Version). Prüft nur, dass Server und Gerät zueinander passen – echte Geräte
 * können sich im Detail anders verhalten. Falsche Version/falscher Schlüssel → Verbindung zu (wie echte Geräte).
 */
function fakeTuya(version: TuyaVersion, key = KEY) {
  const localKey: Buffer = Buffer.from(key);
  const dps: Record<string, unknown> = { '1': false, '9': 0, '19': 0 };
  const commands: unknown[] = [];

  const handle = (sock: Socket) => {
    let buf: Buffer = Buffer.alloc(0);
    let session: Buffer = localKey;
    let localNonce: Buffer | null = null;
    const remoteNonce = randomBytes(16);
    let seq = 100;
    const send = (cmd: number, plain: Buffer, opts: { headerInPlain?: boolean } = {}) => {
      const body = opts.headerInPlain ? Buffer.concat([header(version), plain]) : plain;
      if (version === '3.5') sock.write(pack6699(seq++, cmd, Buffer.concat([retcode(), body]), session));
      else if (version === '3.4') sock.write(pack55AA(seq++, cmd, Buffer.concat([retcode(), ecbEncrypt(session, body)]), session));
      else
        sock.write(
          pack55AA(
            seq++,
            cmd,
            Buffer.concat([retcode(), opts.headerInPlain ? Buffer.concat([header('3.3'), ecbEncrypt(session, plain)]) : ecbEncrypt(session, plain)]),
            null,
          ),
        );
    };
    const status = () => Buffer.from(JSON.stringify({ devId: DEV_ID, dps }));

    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      let frames;
      try {
        ({ frames, rest: buf } = unpackFrames(buf, { hmacKey: version === '3.4' ? session : null, gcmKey: version === '3.5' ? session : null }));
        buf = Buffer.from(buf);
      } catch {
        return sock.destroy();
      }
      for (const f of frames) {
        let plain: Buffer;
        try {
          if (version === '3.5') plain = f.payload;
          else if (version === '3.4') plain = ecbDecrypt(session, f.payload);
          else plain = ecbDecrypt(session, f.payload.subarray(f.payload.subarray(0, 3).toString() === '3.3' ? 15 : 0));
        } catch {
          return sock.destroy();
        }
        if (plain.subarray(0, 3).toString() === version) plain = plain.subarray(15);

        if (f.cmd === CMD.SESS_KEY_NEG_START) {
          if (version === '3.3') return sock.destroy();
          localNonce = plain.subarray(0, 16);
          send(CMD.SESS_KEY_NEG_RESP, Buffer.concat([remoteNonce, hmac(localKey, localNonce)]));
        } else if (f.cmd === CMD.SESS_KEY_NEG_FINISH) {
          if (!localNonce || !hmac(localKey, remoteNonce).equals(plain.subarray(0, 32))) return sock.destroy();
          const x = Buffer.alloc(16);
          for (let i = 0; i < 16; i++) x[i] = localNonce[i] ^ remoteNonce[i];
          if (version === '3.4') session = ecbEncrypt(localKey, x, false);
          else {
            const c = createCipheriv('aes-128-gcm', localKey, localNonce.subarray(0, 12));
            session = Buffer.concat([c.update(x), c.final()]);
          }
        } else if (f.cmd === CMD.DP_QUERY || f.cmd === CMD.DP_QUERY_NEW) {
          if ((version === '3.3') !== (f.cmd === CMD.DP_QUERY)) return sock.destroy();
          send(version === '3.3' ? CMD.DP_QUERY : CMD.DP_QUERY_NEW, status());
        } else if (f.cmd === CMD.CONTROL || f.cmd === CMD.CONTROL_NEW) {
          const j = JSON.parse(plain.toString()) as { dps?: Record<string, unknown>; data?: { dps?: Record<string, unknown> } };
          const set = j.dps ?? j.data?.dps ?? {};
          commands.push(set);
          Object.assign(dps, set);
          dps['19'] = dps['1'] ? 1234 : 0;
          send(CMD.STATUS, Buffer.from(JSON.stringify({ protocol: 4, t: 1, data: { dps: set } })), { headerInPlain: true });
        }
      }
    });
    sock.on('error', () => {});
  };

  const server: Server = createServer(handle);
  return {
    dps,
    commands,
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return (server.address() as AddressInfo).port;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe('Tuya lokal', () => {
  for (const version of ['3.3', '3.4', '3.5'] as const) {
    it(`Protokoll ${version}: Version erkennen, Status lesen, schalten`, async () => {
      const dev = fakeTuya(version);
      const port = await dev.start();
      cleanup.push(dev.close);
      const cfg = { host: '127.0.0.1', port, id: DEV_ID, key: KEY };
      const found = await tuyaDetect(cfg);
      expect(found.version).toBe(version);
      expect(found.dps['1']).toBe(false);
      await tuyaSet({ ...cfg, version }, { '1': true });
      expect(dev.commands).toEqual([{ '1': true }]);
      expect((await tuyaStatus({ ...cfg, version }))['19']).toBe(1234);
    }, 20_000);
  }

  it('Suche im Heimnetz: falscher Schlüssel → nicht gefunden', async () => {
    const dev = fakeTuya('3.3', 'ffffffffffffffff');
    const port = await dev.start();
    cleanup.push(dev.close);
    expect(await tuyaFind(['127.0.0.1'], { id: DEV_ID, key: KEY, port })).toBeNull();
    const right = fakeTuya('3.5');
    const port2 = await right.start();
    cleanup.push(right.close);
    expect(await tuyaFind(['127.0.0.1'], { id: DEV_ID, key: KEY, port: port2 })).toMatchObject({ host: '127.0.0.1', version: '3.5' });
  }, 30_000);

  it('falscher Schlüssel → verständlicher Fehler', async () => {
    const dev = fakeTuya('3.4', 'ffffffffffffffff');
    const port = await dev.start();
    cleanup.push(dev.close);
    await expect(tuyaStatus({ host: '127.0.0.1', port, id: DEV_ID, key: KEY, version: '3.4' })).rejects.toThrow(/Schlüssel|Verbindung|Prüfsumme/);
  }, 20_000);

  it('Cloud-Anfragen werden wie von Tuya verlangt signiert', () => {
    const sign = signRequest({ clientId: 'cid', secret: 'sec', t: '1700000000000', method: 'GET', path: '/v1.0/token?grant_type=1' });
    const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const expected = createHmac('sha256', 'sec').update(`cid1700000000000GET\n${empty}\n\n/v1.0/token?grant_type=1`).digest('hex').toUpperCase();
    expect(sign).toBe(expected);
  });
});

describe('Tuya auf der Seite „Zuhause“', () => {
  function capturingModule() {
    const box: { ctx: ModuleContext | null } = { ctx: null };
    const module = {
      ...homeModule,
      routes: (app: Parameters<NonNullable<typeof homeModule.routes>>[0], ctx: ModuleContext) => ((box.ctx = ctx), homeModule.routes!(app, ctx)),
    };
    return { module, box };
  }

  it('Steckdose aus dem Tuya-Konto wählen, einrichten und schalten; Schlüssel bleibt im Server', async () => {
    const dev = fakeTuya('3.4');
    const port = await dev.start();
    cleanup.push(dev.close);
    const cloudCalls: string[] = [];
    const cloudFetch = async (url: string, init: { headers: Record<string, string> }) => {
      cloudCalls.push(url);
      expect(init.headers.client_id).toBe('my-access-id');
      if (url.includes('/v1.0/token')) return Response.json({ success: true, result: { access_token: 'tok', expire_time: 7200 } });
      expect(init.headers.access_token).toBe('tok');
      return Response.json({
        success: true,
        result: {
          devices: [
            { id: DEV_ID, name: 'Kaffeemaschine', local_key: KEY, product_name: 'Smart Plug', category: 'cz', online: true },
            // Rauchmelder: nichts zu schalten → nicht in der Auswahl
            { id: 'bf0000000000smoke1', name: 'Rauchmelder EG', local_key: 'aaaaaaaaaaaaaaaa', product_name: 'Smoke', category: 'ywbj', online: true },
          ],
          has_more: false,
        },
      });
    };

    const { module, box } = capturingModule();
    const noKeys = await testApp({ modules: [module] });
    cleanup.unshift(noKeys.close);
    const fam0 = await withFamily(noKeys);
    const missing = await noKeys.app.inject({ method: 'POST', url: '/api/home/tuya/devices', headers: { cookie: fam0.anna } });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toContain('TUYA_ACCESS_ID');

    const t = await testApp({ modules: [module], env: { TUYA_ACCESS_ID: 'my-access-id', TUYA_ACCESS_SECRET: 'my-secret' } });
    cleanup.unshift(t.close);
    useTuyaTest(box.ctx!, { port, cloudFetch, scanHosts: ['127.0.0.2', '127.0.0.1'] });
    const { anna, lena } = await withFamily(t);

    expect((await t.app.inject({ method: 'POST', url: '/api/home/tuya/devices', headers: { cookie: lena } })).statusCode).toBe(403);
    const list = await t.app.inject({ method: 'POST', url: '/api/home/tuya/devices', headers: { cookie: anna } });
    expect(list.statusCode).toBe(200);
    expect(list.json().devices).toEqual([{ id: DEV_ID, name: 'Kaffeemaschine', product: 'Smart Plug', category: 'cz', online: true, used: false }]);
    expect(list.body).not.toContain(KEY);

    // IP suchen: nur die Adresse mit offenem Port und passendem Schlüssel
    const find = await t.app.inject({ method: 'POST', url: '/api/home/tuya/find', headers: { cookie: anna }, payload: { tuyaId: DEV_ID } });
    expect(find.statusCode).toBe(200);
    expect(find.json()).toMatchObject({ host: '127.0.0.1', version: '3.4' });
    expect((await t.app.inject({ method: 'POST', url: '/api/home/tuya/find', headers: { cookie: lena }, payload: { tuyaId: DEV_ID } })).statusCode).toBe(403);

    const probe = await t.app.inject({
      method: 'POST',
      url: '/api/home/tuya/probe',
      headers: { cookie: anna },
      payload: { tuyaId: DEV_ID, host: '127.0.0.1' },
    });
    expect(probe.statusCode).toBe(200);
    expect(probe.json()).toEqual({ version: '3.4', switches: [{ id: 1, on: false }], power: 0 });

    // Tuya nur für Schalter
    const garage = await t.app.inject({
      method: 'POST',
      url: '/api/home/devices',
      headers: { cookie: anna },
      payload: { name: 'Tor', kind: 'garage', driver: 'tuya', tuyaId: DEV_ID, host: '127.0.0.1' },
    });
    expect(garage.statusCode).toBe(400);

    const created = await t.app.inject({
      method: 'POST',
      url: '/api/home/devices',
      headers: { cookie: anna },
      payload: { name: 'Kaffeemaschine', kind: 'switch', driver: 'tuya', tuyaId: DEV_ID, host: '127.0.0.1', channel: 1 },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as number;

    const dash = await t.app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: anna } });
    expect(dash.body).not.toContain(KEY);
    const devices = (t.registry.get('home')?.data as { devices: Record<string, unknown>[] }).devices;
    expect(devices[0]).toMatchObject({ driver: 'tuya', tuyaId: DEV_ID, online: true, on: false, power: 0 });
    expect(JSON.stringify(devices)).not.toContain(KEY);

    const on = await t.app.inject({ method: 'POST', url: `/api/home/devices/${id}/action`, headers: { cookie: anna }, payload: { action: 'on' } });
    expect(on.statusCode).toBe(200);
    expect(dev.commands).toEqual([{ '1': true }]);
    await t.registry.refresh('home');
    expect((t.registry.get('home')?.data as { devices: Record<string, unknown>[] }).devices[0]).toMatchObject({ on: true, power: 123.4 });

    const history = await t.app.inject({ method: 'GET', url: '/api/audit', headers: { cookie: anna } });
    expect(history.body).toContain('Kaffeemaschine eingeschaltet');
    expect(history.body).not.toContain(KEY);
    // Schlüssel nur einmal geholt (Liste im Speicher)
    expect(cloudCalls.filter((u) => u.includes('/devices')).length).toBe(1);
  }, 30_000);
});
