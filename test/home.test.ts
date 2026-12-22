import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { testApp, withFamily } from './helpers.ts';
import { autoCloseTick, homeModule } from '../server/modules/home/index.ts';
import { actionPath, parseGen1Status, parseGen2Status } from '../server/modules/home/shelly.ts';
import type { ModuleContext } from '../server/core/module.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.shift()!();
});

/**
 * Nachgebauter Shelly im Heimnetz. Gen2: Shelly Plus 1 (Relais + Eingang = Tor-Sensor), optional mit Passwort (Digest SHA-256).
 * Gen1: Shelly 2.5 im Rollladen-Modus.
 */
function fakeShelly(opts: { gen: 1 | 2; password?: string; mode?: 'relay' | 'roller' }) {
  const calls: string[] = [];
  const state = { output: false, input: true /* Reedkontakt zu = Tor geschlossen */, roller: 'stop', pos: 100 };
  const nonce = 'abc123';
  const realm = 'shellyplus1-aabbcc';
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');

  const authorized = (req: IncomingMessage) => {
    if (!opts.password) return true;
    const h = String(req.headers.authorization ?? '');
    if (opts.gen === 1) return h === `Basic ${Buffer.from(`admin:${opts.password}`).toString('base64')}`;
    const p = Object.fromEntries([...h.matchAll(/(\w+)="?([^",]*)"?/g)].map((m) => [m[1], m[2]]));
    const ha1 = sha(`admin:${realm}:${opts.password}`);
    const ha2 = sha(`GET:${p.uri}`);
    return p.response === sha(`${ha1}:${nonce}:${p.nc}:${p.cnonce}:auth:${ha2}`);
  };

  const json = (res: ServerResponse, body: unknown) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/shelly') {
      return json(
        res,
        opts.gen === 2 ? { id: realm, model: 'SNSW-001X16EU', gen: 2, name: 'Garage', auth_en: !!opts.password } : { type: 'SHSW-25', auth: !!opts.password },
      );
    }
    if (!authorized(req)) {
      res.writeHead(401, {
        'www-authenticate': opts.gen === 2 ? `Digest qop="auth", realm="${realm}", nonce="${nonce}", algorithm=SHA-256` : 'Basic realm="shelly"',
      });
      return res.end();
    }
    calls.push(`${url.pathname}${url.search}`);
    if (opts.gen === 2) {
      if (url.pathname === '/rpc/Shelly.GetStatus')
        return json(res, { 'switch:0': { id: 0, output: state.output, apower: state.output ? 12.5 : 0 }, 'input:0': { id: 0, state: state.input } });
      if (url.pathname === '/rpc/Switch.Set') {
        state.output = url.searchParams.get('on') === 'true';
        // Impuls am Garagentor: das Tor fährt zu bzw. auf
        if (url.searchParams.get('toggle_after')) state.input = !state.input;
        return json(res, { was_on: false });
      }
    } else {
      if (url.pathname === '/status')
        return json(res, {
          rollers: [{ state: state.roller, current_pos: state.pos, last_direction: 'open' }],
          meters: [{ power: 0 }],
          inputs: [{ input: 0 }, { input: 0 }],
        });
      if (url.pathname === '/roller/0') {
        state.roller = url.searchParams.get('go') ?? 'stop';
        return json(res, { state: state.roller });
      }
    }
    res.writeHead(404);
    res.end();
  });

  return {
    calls,
    state,
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return `127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** homeModule, das seinen Kontext für die Tests herausgibt */
function capturingModule() {
  const box: { ctx: ModuleContext | null } = { ctx: null };
  const module = {
    ...homeModule,
    routes: (app: Parameters<NonNullable<typeof homeModule.routes>>[0], ctx: ModuleContext) => ((box.ctx = ctx), homeModule.routes!(app, ctx)),
  };
  return { module, box };
}

describe('Shelly-Schnittstelle', () => {
  it('liest Gen2- und Gen1-Status und baut die richtigen Befehle', () => {
    const g2 = parseGen2Status({
      'switch:1': { output: true, apower: 3.2 },
      'switch:0': { output: false },
      'input:0': { state: true },
      'input:1': { state: null },
      'cover:0': { state: 'closing', current_pos: 40 },
      sys: {},
    });
    expect(g2.switches.map((s) => s.id)).toEqual([0, 1]);
    expect(g2.switches[1]).toEqual({ id: 1, on: true, power: 3.2 });
    expect(g2.inputs).toEqual([{ id: 0, on: true }]); // Taster-Eingang (state null) zählt nicht
    expect(g2.covers[0]).toEqual({ id: 0, state: 'closing', position: 40 });

    const g1 = parseGen1Status({ relays: [{ ison: true }], meters: [{ power: 55 }], inputs: [{ input: 1 }] });
    expect(g1.switches[0]).toEqual({ id: 0, on: true, power: 55 });
    expect(g1.inputs[0].on).toBe(true);
    // Shelly 1 mit Add-on: Magnetschalter am Digitaleingang
    expect(parseGen1Status({ relays: [{ ison: false }], inputs: [{ input: 0 }], ext_switch: { '0': { input: 1 } } }).inputs).toEqual([
      { id: 0, on: false },
      { id: 100, on: true },
    ]);
    expect(parseGen1Status({ rollers: [{ state: 'stop', current_pos: 0 }] }).covers[0].state).toBe('closed');

    expect(actionPath(2, { type: 'pulse', id: 0 })).toBe('/rpc/Switch.Set?id=0&on=true&toggle_after=1');
    expect(actionPath(2, { type: 'cover', id: 0, go: 'stop' })).toBe('/rpc/Cover.Stop?id=0');
    expect(actionPath(1, { type: 'switch', id: 1, on: false })).toBe('/relay/1?turn=off');
    expect(actionPath(1, { type: 'cover', id: 0, go: 'open' })).toBe('/roller/0?go=open');
    expect(actionPath(2, { type: 'position', id: 0, pos: 47 })).toBe('/rpc/Cover.GoToPosition?id=0&pos=47');
    expect(actionPath(1, { type: 'position', id: 0, pos: 47 })).toBe('/roller/0?go=to_pos&roller_pos=47');
  });
});

describe('Seite „Zuhause“', () => {
  it('ohne Geräte leer; einrichten nur für Admins; Shelly mit Passwort (Digest) wird erkannt', async () => {
    const dev = fakeShelly({ gen: 2, password: 'geheim' });
    const host = await dev.start();
    cleanup.push(dev.close);
    const { module } = capturingModule();
    const t = await testApp({ modules: [module], env: { SHELLY_PASSWORD: 'geheim' } });
    cleanup.unshift(t.close);
    const { anna, lena } = await withFamily(t);

    expect(t.registry.get('home')?.data).toEqual({ devices: [] });

    const probeLena = await t.app.inject({ method: 'POST', url: '/api/home/probe', headers: { cookie: lena }, payload: { host } });
    expect(probeLena.statusCode).toBe(403);
    const probe = await t.app.inject({ method: 'POST', url: '/api/home/probe', headers: { cookie: anna }, payload: { host } });
    expect(probe.statusCode).toBe(200);
    expect(probe.json()).toMatchObject({ gen: 2, name: 'Garage', status: { switches: [{ id: 0 }], inputs: [{ id: 0, on: true }] } });

    // Automatisch schließen geht nur mit Sensor
    const noSensor = await t.app.inject({
      method: 'POST',
      url: '/api/home/devices',
      headers: { cookie: anna },
      payload: { name: 'Garagentor', kind: 'garage', host, channel: 0, sensorInput: null, autoClose: '20:00' },
    });
    expect(noSensor.statusCode).toBe(400);

    const created = await t.app.inject({
      method: 'POST',
      url: '/api/home/devices',
      headers: { cookie: anna },
      payload: { name: 'Garagentor', kind: 'garage', host, channel: 0, sensorInput: 0, autoClose: '20:00' },
    });
    expect(created.statusCode).toBe(201);
    const devices = (t.registry.get('home')?.data as { devices: { garage: string; online: boolean; autoClose: string }[] }).devices;
    expect(devices[0]).toMatchObject({ online: true, garage: 'closed', autoClose: '20:00' });
  });

  it('schalten: Anmeldung nötig, Tor bekommt nur einen Impuls, wenn es nicht schon so steht; Verlauf mit Namen', async () => {
    const dev = fakeShelly({ gen: 2 });
    const host = await dev.start();
    cleanup.push(dev.close);
    const t = await testApp({ modules: [capturingModule().module] });
    cleanup.unshift(t.close);
    const { anna, lena, lenaId } = await withFamily(t);
    const id = (
      await t.app.inject({
        method: 'POST',
        url: '/api/home/devices',
        headers: { cookie: anna },
        payload: { name: 'Garagentor', kind: 'garage', host, sensorInput: 0 },
      })
    ).json().id;

    expect((await t.app.inject({ method: 'POST', url: `/api/home/devices/${id}/action`, payload: { action: 'open' } })).statusCode).toBe(401);

    // Kinder sehen „Zuhause“ erst mit Freigabe – ohne Anmeldung nie
    const ids = async (cookie?: string) =>
      ((await t.app.inject({ method: 'GET', url: '/api/dashboard', headers: cookie ? { cookie } : {} })).json().modules as { id: string }[]).map((m) => m.id);
    expect(await ids()).not.toContain('home');
    expect(await ids(lena)).not.toContain('home');
    expect(await ids(anna)).toContain('home');
    expect((await t.app.inject({ method: 'GET', url: '/api/modules/home', headers: { cookie: lena } })).statusCode).toBe(404);
    expect(
      (await t.app.inject({ method: 'POST', url: `/api/home/devices/${id}/action`, headers: { cookie: lena }, payload: { action: 'open' } })).statusCode,
    ).toBe(403);
    expect((await t.app.inject({ method: 'PATCH', url: `/api/users/${lenaId}`, headers: { cookie: lena }, payload: { home: true } })).statusCode).toBe(403);
    const granted = await t.app.inject({ method: 'PATCH', url: `/api/users/${lenaId}`, headers: { cookie: anna }, payload: { home: true } });
    expect(granted.json().home).toBe(true);
    expect(await ids(lena)).toContain('home');

    // Tor ist zu → „Schließen“ tut nichts
    const close = await t.app.inject({ method: 'POST', url: `/api/home/devices/${id}/action`, headers: { cookie: lena }, payload: { action: 'close' } });
    expect(close.json()).toEqual({ ok: true, changed: false });
    expect(dev.calls.some((c) => c.startsWith('/rpc/Switch.Set'))).toBe(false);

    const open = await t.app.inject({ method: 'POST', url: `/api/home/devices/${id}/action`, headers: { cookie: lena }, payload: { action: 'open' } });
    expect(open.json()).toEqual({ ok: true, changed: true });
    expect(dev.calls).toContain('/rpc/Switch.Set?id=0&on=true&toggle_after=1');
    expect(dev.state.input).toBe(false); // jetzt offen

    expect(
      (await t.app.inject({ method: 'POST', url: `/api/home/devices/${id}/action`, headers: { cookie: lena }, payload: { action: 'stop' } })).statusCode,
    ).toBe(400);

    const audit = (await t.app.inject({ method: 'GET', url: '/api/audit', headers: { cookie: anna } })).json() as { summary: string }[];
    expect(audit.some((a) => a.summary === 'Lena hat Garagentor geöffnet')).toBe(true);
  });

  it('Leinwand an einem Gen1-Shelly (Rollladen-Modus) und Schalter', async () => {
    const roller = fakeShelly({ gen: 1, mode: 'roller' });
    const plug = fakeShelly({ gen: 2 });
    const rollerHost = await roller.start();
    const plugHost = await plug.start();
    cleanup.push(roller.close, plug.close);
    const t = await testApp({ modules: [capturingModule().module] });
    cleanup.unshift(t.close);
    const { anna } = await withFamily(t);
    const screen = (
      await t.app.inject({
        method: 'POST',
        url: '/api/home/devices',
        headers: { cookie: anna },
        payload: { name: 'Leinwand', kind: 'cover', host: rollerHost },
      })
    ).json().id;
    const lamp = (
      await t.app.inject({
        method: 'POST',
        url: '/api/home/devices',
        headers: { cookie: anna },
        payload: { name: 'Stehlampe', kind: 'switch', host: plugHost, area: '  Lampen ', icon: 'lamp' },
      })
    ).json().id;
    const tooLong = await t.app.inject({
      method: 'POST',
      url: '/api/home/devices',
      headers: { cookie: anna },
      payload: { name: 'X', kind: 'switch', host: plugHost, area: 'x'.repeat(31) },
    });
    expect(tooLong.statusCode).toBe(400);
    const lampView = (t.registry.get('home')?.data as { devices: { name: string; area: string | null; icon: string }[] }).devices.find(
      (d) => d.name === 'Stehlampe',
    );
    expect(lampView).toMatchObject({ area: 'Lampen', icon: 'lamp' });

    // Alle Lampen auf einmal: ein Eintrag im Verlauf; unbekannter Bereich → 404
    const all = await t.app.inject({ method: 'POST', url: '/api/home/areas/action', headers: { cookie: anna }, payload: { area: 'Lampen', action: 'on' } });
    expect(all.statusCode).toBe(200);
    expect(all.json().failed).toEqual([]);
    expect(plug.calls).toContain('/rpc/Switch.Set?id=0&on=true');
    expect((await t.app.inject({ method: 'POST', url: '/api/home/areas/action', headers: { cookie: anna }, payload: { area: 'Keller', action: 'on' } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'POST', url: '/api/home/areas/action', payload: { area: 'Lampen', action: 'on' } })).statusCode).toBe(401);
    const log = (await t.app.inject({ method: 'GET', url: '/api/audit', headers: { cookie: anna } })).json() as { summary: string }[];
    expect(log.some((e) => e.summary === 'Anna hat alle Lampen eingeschaltet')).toBe(true);
    plug.calls.length = 0;

    let devices = (t.registry.get('home')?.data as { devices: { name: string; cover: unknown; on: boolean | null }[] }).devices;
    expect(devices.find((d) => d.name === 'Leinwand')?.cover).toEqual({ state: 'open', position: 100 });

    await t.app.inject({ method: 'POST', url: `/api/home/devices/${screen}/action`, headers: { cookie: anna }, payload: { action: 'close' } });
    expect(roller.calls).toContain('/roller/0?go=close');
    // Ohne Lieblingsposition gibt es „position“ nicht; mit 47 % fährt „▼“ nur bis dorthin
    expect(
      (await t.app.inject({ method: 'POST', url: `/api/home/devices/${screen}/action`, headers: { cookie: anna }, payload: { action: 'position' } }))
        .statusCode,
    ).toBe(400);
    const edit = await t.app.inject({
      method: 'PUT',
      url: `/api/home/devices/${screen}`,
      headers: { cookie: anna },
      payload: { name: 'Leinwand', kind: 'cover', host: rollerHost, coverPosition: 47 },
    });
    expect(edit.statusCode).toBe(200);
    expect(
      (t.registry.get('home')?.data as { devices: { name: string; coverPosition: number | null }[] }).devices.find((d) => d.name === 'Leinwand')?.coverPosition,
    ).toBe(47);
    await t.app.inject({ method: 'POST', url: `/api/home/devices/${screen}/action`, headers: { cookie: anna }, payload: { action: 'position' } });
    expect(roller.calls).toContain('/roller/0?go=to_pos&roller_pos=47');
    await t.app.inject({ method: 'POST', url: `/api/home/devices/${lamp}/action`, headers: { cookie: anna }, payload: { action: 'on' } });
    expect(plug.calls).toContain('/rpc/Switch.Set?id=0&on=true');
    await t.registry.refresh('home');
    devices = (t.registry.get('home')?.data as { devices: typeof devices }).devices;
    expect(devices.find((d) => d.name === 'Stehlampe')?.on).toBe(true);

    // Shelly weg → Gerät „nicht erreichbar“, der Rest läuft weiter
    await roller.close();
    roller.close = async () => {};
    await t.registry.refresh('home');
    const after = (t.registry.get('home')?.data as { devices: { name: string; online: boolean; error: string | null }[] }).devices;
    expect(after.find((d) => d.name === 'Leinwand')).toMatchObject({ online: false });
    expect(after.find((d) => d.name === 'Leinwand')?.error).toMatch(/nicht erreichbar/);
    expect(after.find((d) => d.name === 'Stehlampe')?.online).toBe(true);
  });

  it('abends: offenes Tor wird um 20:00 geschlossen, einmal am Tag, mit Nachricht; geschlossenes bleibt in Ruhe', async () => {
    const dev = fakeShelly({ gen: 2 });
    const host = await dev.start();
    cleanup.push(dev.close);
    const sent: string[] = [];
    const { module, box } = capturingModule();
    const t = await testApp({
      modules: [module],
      now: new Date('2026-12-21T18:59:00Z'), // 19:59 in Berlin
      notifyFetch: async (_u, init) => {
        sent.push(String(init?.body));
        return new Response('{}', { status: 200 });
      },
    });
    cleanup.unshift(t.close);
    const { anna } = await withFamily(t);
    await t.app.inject({
      method: 'POST',
      url: '/api/home/devices',
      headers: { cookie: anna },
      payload: { name: 'Garagentor', kind: 'garage', host, sensorInput: 0, autoClose: '20:00' },
    });
    const settings = (await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } })).json();
    expect(settings.garage).toBe(true);
    await t.app.inject({
      method: 'PUT',
      url: '/api/me/notifications',
      headers: { cookie: anna },
      payload: { rules: { ...settings.rules, garage: { enabled: true } } },
    });

    dev.state.input = false; // Tor offen
    await autoCloseTick(box.ctx!, 0);
    expect(dev.calls.some((c) => c.includes('toggle_after'))).toBe(false); // noch nicht 20:00

    t.setNow(new Date('2026-12-21T19:00:30Z'));
    await autoCloseTick(box.ctx!, 0);
    expect(dev.calls.filter((c) => c.includes('toggle_after'))).toHaveLength(1);
    expect(dev.state.input).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.some((b) => b.includes('Garagentor geschlossen') && b.includes('20:00'))).toBe(true);

    // Gleicher Abend: kein zweiter Impuls, auch wenn wieder jemand aufmacht
    dev.state.input = false;
    t.setNow(new Date('2026-12-21T19:05:00Z'));
    await autoCloseTick(box.ctx!, 0);
    expect(dev.calls.filter((c) => c.includes('toggle_after'))).toHaveLength(1);

    // Nächster Abend, Tor ist zu → nichts tun, keine Nachricht
    dev.state.input = true;
    sent.length = 0;
    t.setNow(new Date('2026-12-22T19:01:00Z'));
    await autoCloseTick(box.ctx!, 0);
    expect(dev.calls.filter((c) => c.includes('toggle_after'))).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });
});
