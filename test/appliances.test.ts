import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { testApp, withFamily } from './helpers.ts';
import { appliancesModule, programLabel, temperatureLabel, timings, type ApplianceEvent } from '../server/modules/appliances/index.ts';
import { HomeConnectClient, parseSseBlock, type Tokens } from '../server/modules/appliances/homeconnect.ts';

const WASHER = 'SIEMENS-WM14-000000000001';
const OVEN = 'BOSCH-HBG-000000000002';

/** Nachgebauter Home-Connect-Server: Anmeldung (Device Flow), Geräte, Zustand, Programm, Ereignis-Strom */
async function fakeHomeConnect() {
  const calls: { method: string; path: string; body: string; auth: string | undefined }[] = [];
  let pendingPolls = 1;
  const streams = new Set<ServerResponse>();
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0];
      calls.push({ method: req.method ?? '', path, body, auth: req.headers.authorization });
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const form = new URLSearchParams(body);
      if (path === '/security/oauth/device_authorization') {
        if (form.get('client_id') !== 'my-client') return send(400, { error: 'invalid_client' });
        return send(200, {
          device_code: 'dev-code-1',
          user_code: 'ABCD-1234',
          verification_uri: 'https://verify.example/device',
          verification_uri_complete: 'https://verify.example/device?user_code=ABCD-1234',
          expires_in: 300,
          interval: 0,
        });
      }
      if (path === '/security/oauth/token') {
        if (form.get('grant_type') === 'device_code') {
          if (pendingPolls-- > 0) return send(400, { error: 'authorization_pending' });
          return send(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 86400 });
        }
        if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === 'refresh-old') {
          return send(200, { access_token: 'access-new', expires_in: 86400 });
        }
        return send(400, { error: 'invalid_grant' });
      }
      if (req.headers.authorization !== 'Bearer access-1') return send(401, { error: { key: 'invalid_token' } });
      if (path === '/api/homeappliances')
        return send(200, {
          data: {
            homeappliances: [
              { haId: OVEN, name: 'Backofen', type: 'Oven', brand: 'BOSCH', connected: true },
              { haId: WASHER, name: 'Waschmaschine', type: 'Washer', brand: 'SIEMENS', connected: true },
            ],
          },
        });
      if (path === `/api/homeappliances/${WASHER}/status`)
        return send(200, {
          data: {
            status: [
              { key: 'BSH.Common.Status.OperationState', value: 'BSH.Common.EnumType.OperationState.Run' },
              { key: 'BSH.Common.Status.DoorState', value: 'BSH.Common.EnumType.DoorState.Locked' },
            ],
          },
        });
      if (path === `/api/homeappliances/${WASHER}/programs/active`)
        return send(200, {
          data: {
            key: 'LaundryCare.Washer.Program.Cotton',
            options: [
              { key: 'BSH.Common.Option.RemainingProgramTime', value: 3600, unit: 'seconds' },
              { key: 'BSH.Common.Option.ProgramProgress', value: 40, unit: '%' },
              { key: 'LaundryCare.Washer.Option.Temperature', value: 'LaundryCare.Washer.EnumType.Temperature.GC40' },
            ],
          },
        });
      if (path === `/api/homeappliances/${OVEN}/status`)
        return send(200, { data: { status: [{ key: 'BSH.Common.Status.OperationState', value: 'BSH.Common.EnumType.OperationState.Inactive' }] } });
      if (path === '/api/homeappliances/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('event: KEEP-ALIVE\ndata:\n\n');
        streams.add(res);
        res.on('close', () => streams.delete(res));
        return;
      }
      return send(404, { error: { key: 'SDK.Error.NotFound' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    calls,
    streams,
    emit(type: string, haId: string, items: unknown[]) {
      for (const s of streams) s.write(`event: ${type}\ndata: ${JSON.stringify({ items, haId })}\nid: ${haId}\n\n`);
    },
    async close() {
      for (const s of streams) s.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function until<T>(fn: () => T | Promise<T>, what: string, ms = 3000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Zeit abgelaufen: ${what}`);
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

describe('Home Connect: Hilfen', () => {
  it('liest SSE-Blöcke', () => {
    expect(parseSseBlock('event: KEEP-ALIVE\ndata:')).toBeNull();
    expect(parseSseBlock(': Kommentar')).toBeNull();
    const e = parseSseBlock(
      `event: STATUS\ndata: {"items":[{"key":"BSH.Common.Status.DoorState","value":"BSH.Common.EnumType.DoorState.Open"}],"haId":"X1"}\nid: X1`,
    );
    expect(e).toEqual({ type: 'STATUS', haId: 'X1', items: [{ key: 'BSH.Common.Status.DoorState', value: 'BSH.Common.EnumType.DoorState.Open' }] });
    expect(parseSseBlock('event: DISCONNECTED\ndata:\nid: X2')).toEqual({ type: 'DISCONNECTED', haId: 'X2', items: [] });
  });

  it('übersetzt Programme und Temperaturen', () => {
    expect(programLabel('LaundryCare.Washer.Program.Cotton', null)).toBe('Baumwolle');
    expect(programLabel('LaundryCare.Washer.Program.Cotton.CottonEco', null)).toBe('Eco 40-60');
    expect(programLabel('Cooking.Oven.Program.HeatingMode.HotAir', null)).toBe('Heißluft');
    expect(programLabel('X.Y.Unbekannt', null)).toBe('Unbekannt');
    expect(programLabel('X.Y.Cotton', 'Baumwolle (Name vom Gerät)')).toBe('Baumwolle (Name vom Gerät)');
    expect(temperatureLabel('LaundryCare.Washer.EnumType.Temperature.GC40')).toBe('40°');
    expect(temperatureLabel('LaundryCare.Washer.EnumType.Temperature.Cold')).toBe('kalt');
  });

  it('erneuert das Access-Token kurz vor Ablauf', async () => {
    const hc = await fakeHomeConnect();
    cleanup.push(hc.close);
    let tokens: Tokens = { accessToken: 'access-old', refreshToken: 'refresh-old', expiresAt: Date.now() + 60_000 };
    const client = new HomeConnectClient({
      apiUrl: hc.url,
      clientId: 'my-client',
      clientSecret: 'my-secret',
      loadTokens: () => tokens,
      saveTokens: (t) => (tokens = t),
    });
    expect(await client.accessToken()).toBe('access-new');
    // Ohne neues Refresh-Token bleibt das alte
    expect(tokens.refreshToken).toBe('refresh-old');
    const call = hc.calls.find((c) => c.path === '/security/oauth/token')!;
    expect(new URLSearchParams(call.body).get('client_secret')).toBe('my-secret');
  });
});

describe('Hausgeräte-Modul', () => {
  it('verbindet per Code, zeigt die Geräte und meldet „fertig“', async () => {
    Object.assign(timings, { minBackoffMs: 50, minPollMs: 30 });
    const hc = await fakeHomeConnect();
    cleanup.push(hc.close);
    const t = await testApp({
      modules: [appliancesModule],
      env: { HOMECONNECT_CLIENT_ID: 'my-client', HOMECONNECT_CLIENT_SECRET: 'my-secret', HOMECONNECT_API_URL: hc.url },
    });
    cleanup.unshift(t.close);
    const events: ApplianceEvent[] = [];
    t.bus.on('appliance', (e: ApplianceEvent) => events.push(e));
    const { anna, lena } = await withFamily(t);
    const mod = async () => (await t.app.inject({ method: 'GET', url: '/api/modules/appliances' })).json();

    expect((await mod()).data).toEqual({ linked: false, appliances: [] });
    expect((await t.app.inject({ method: 'POST', url: '/api/appliances/link', headers: { cookie: lena } })).statusCode).toBe(403);

    const start = await t.app.inject({ method: 'POST', url: '/api/appliances/link', headers: { cookie: anna } });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toMatchObject({ state: 'pending', userCode: 'ABCD-1234', url: 'https://verify.example/device?user_code=ABCD-1234' });
    expect(start.body).not.toContain('dev-code-1');

    await until(
      async () => (await t.app.inject({ method: 'GET', url: '/api/appliances/link', headers: { cookie: anna } })).json().state === 'linked',
      'verbunden',
    );
    const data = await until(async () => {
      const m = await mod();
      return m.data.appliances.length === 2 && hc.streams.size === 1 ? m : null;
    }, 'Geräte geladen');
    // Zugangsdaten nie im Frontend
    expect(JSON.stringify(data)).not.toMatch(/access-1|refresh-1|my-secret/);
    const [washer, oven] = data.data.appliances;
    expect(washer).toMatchObject({ name: 'Waschmaschine', kind: 'washer', state: 'run', program: 'Baumwolle 40°', progress: 40 });
    expect(Date.parse(washer.finishAt) - Date.parse('2026-12-20T10:00:00Z')).toBe(3600_000);
    expect(oven).toMatchObject({ name: 'Backofen', kind: 'oven', state: 'off', program: null });

    // Waschmaschine fertig → genau eine Meldung, auch wenn Ereignis und Zustand beide kommen
    hc.emit('EVENT', WASHER, [{ key: 'BSH.Common.Event.ProgramFinished', value: 'BSH.Common.EnumType.EventPresentState.Present' }]);
    hc.emit('STATUS', WASHER, [{ key: 'BSH.Common.Status.OperationState', value: 'BSH.Common.EnumType.OperationState.Finished' }]);
    await until(async () => (await mod()).data.appliances[0].state === 'finished', 'fertig');
    expect(events).toEqual([{ rule: 'laundry', id: WASHER, title: 'Die Wäsche ist fertig', message: 'Waschmaschine · Baumwolle' }]);

    // Backofen vorgeheizt
    hc.emit('NOTIFY', OVEN, [{ key: 'Cooking.Oven.Option.SetpointTemperature', value: 180, unit: '°C' }]);
    hc.emit('STATUS', OVEN, [{ key: 'BSH.Common.Status.OperationState', value: 'BSH.Common.EnumType.OperationState.Run' }]);
    hc.emit('EVENT', OVEN, [{ key: 'Cooking.Oven.Event.PreheatFinished', value: 'BSH.Common.EnumType.EventPresentState.Present' }]);
    await until(() => events.length === 2, 'vorgeheizt');
    expect(events[1]).toMatchObject({ rule: 'oven', title: 'Backofen ist vorgeheizt', message: '180 °C erreicht' });
    expect((await mod()).data.appliances[1]).toMatchObject({ state: 'run', temperature: 180, startedAt: '2026-12-20T10:00:00.000Z', alarmAt: null });

    // Laufzeit (zählt hoch) und Kurzzeitwecker vom Gerät
    hc.emit('NOTIFY', OVEN, [
      { key: 'BSH.Common.Option.ElapsedProgramTime', value: 600, unit: 'seconds' },
      { key: 'BSH.Common.Setting.AlarmClock', value: 300, unit: 'seconds' },
    ]);
    const timed = await until(async () => {
      const o = (await mod()).data.appliances[1];
      return o.alarmAt ? o : null;
    }, 'Wecker');
    expect(timed).toMatchObject({ startedAt: '2026-12-20T09:50:00.000Z', alarmAt: '2026-12-20T10:05:00.000Z', finishAt: null });

    // Ausgeschaltet → grau „Aus“
    hc.emit('DISCONNECTED', WASHER, []);
    await until(async () => (await mod()).data.appliances[0].state === 'off', 'aus');

    // Benachrichtigung „Wäsche fertig“ erscheint erst mit Waschmaschine
    const settings = await t.app.inject({ method: 'GET', url: '/api/me/notifications', headers: { cookie: anna } });
    expect(settings.json()).toMatchObject({ laundry: true, oven: true });

    // Trennen: Zugang weg, Geräte weg, im Verlauf
    expect((await t.app.inject({ method: 'DELETE', url: '/api/appliances/link', headers: { cookie: anna } })).statusCode).toBe(204);
    expect((await mod()).data).toEqual({ linked: false, appliances: [] });
    expect(t.db.prepare("SELECT 1 FROM app_settings WHERE key = 'homeconnect'").get()).toBeUndefined();
    const history = (await t.app.inject({ method: 'GET', url: '/api/audit?module=appliances', headers: { cookie: anna } })).json();
    expect(JSON.stringify(history)).toContain('Anna hat Home Connect getrennt');
  });

  it('ohne Zugangsdaten nicht eingerichtet', async () => {
    const t = await testApp({ modules: [appliancesModule] });
    cleanup.unshift(t.close);
    const m = (await t.app.inject({ method: 'GET', url: '/api/modules/appliances' })).json();
    expect(m.status).toBe('unconfigured');
    expect(m.message).toContain('HOMECONNECT_CLIENT_ID');
  });
});
