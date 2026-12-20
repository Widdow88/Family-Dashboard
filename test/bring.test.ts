import { afterEach, describe, expect, it, vi } from 'vitest';
import { BringClient, parseListItems } from '../server/modules/bring/client.ts';
import { bringModule } from '../server/modules/bring/index.ts';
import { testApp, withFamily } from './helpers.ts';

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** Nachgebauter Bring!-Server mit einer Liste „Zuhause“. */
function fakeBring(options: { loginStatus?: number; expireOnce?: boolean } = {}) {
  const seen: Seen[] = [];
  const state = {
    purchase: [
      { uuid: 'u-milch', itemId: 'Milch', specification: '2 Liter' },
      { uuid: 'u-brot', itemId: 'Brot', specification: '' },
    ],
    recently: [
      { uuid: 'u-eier', itemId: 'Eier', specification: '10 Stück' },
      { uuid: 'u-milch-alt', itemId: 'Milch', specification: '' },
    ],
  };
  let expired = options.expireOnce ?? false;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ method, url, headers, body: init?.body as string | undefined });
    if (url.endsWith('/v2/bringauth')) {
      if (options.loginStatus) return json(options.loginStatus, { message: 'nope' });
      return json(200, { uuid: 'user-1', publicUuid: 'pub-1', bringListUUID: 'list-home', access_token: 'tok', refresh_token: 'r', token_type: 'Bearer', expires_in: 604799 });
    }
    if (expired) {
      expired = false;
      return json(401, {});
    }
    if (url.endsWith('/bringusers/user-1/lists')) return json(200, { lists: [{ listUuid: 'list-home', name: 'Zuhause' }, { listUuid: 'list-party', name: 'Party' }] });
    if (url.endsWith('/v2/bringlists/list-home') && method === 'GET') return json(200, { uuid: 'list-home', status: 'SHARED', items: state });
    if (url.endsWith('/v2/bringlists/list-home/items') && method === 'PUT') {
      for (const c of JSON.parse(String(init!.body)).changes) {
        if (c.operation === 'TO_PURCHASE') state.purchase.push({ uuid: c.uuid, itemId: c.itemId, specification: c.spec });
        if (c.operation === 'TO_RECENTLY') {
          state.purchase = state.purchase.filter((i) => i.uuid !== c.uuid);
          state.recently.unshift({ uuid: c.uuid, itemId: c.itemId, specification: c.spec });
        }
      }
      return new Response(null, { status: 204 });
    }
    return json(404, {});
  }) as typeof fetch;
  return { fetchFn, seen, state };
}

afterEach(() => vi.unstubAllGlobals());

describe('Bring!-Schnittstelle', () => {
  it('meldet sich an, liest Listen und Artikel mit den App-Kopfzeilen', async () => {
    const server = fakeBring();
    const client = new BringClient({ email: 'familie@example.org', password: 'geheim', fetch: server.fetchFn });
    expect(await client.lists()).toEqual([
      { uuid: 'list-home', name: 'Zuhause' },
      { uuid: 'list-party', name: 'Party' },
    ]);
    const login = server.seen[0];
    expect(login.body).toBe('email=familie%40example.org&password=geheim');
    const get = server.seen[1];
    expect(get.headers.Authorization).toBe('Bearer tok');
    expect(get.headers['X-BRING-USER-UUID']).toBe('user-1');
    expect(get.headers['X-BRING-API-KEY']).toBeTruthy();
    expect(client.defaultListUuid).toBe('list-home');
  });

  it('meldet sich nach abgelaufener Anmeldung neu an', async () => {
    const server = fakeBring({ expireOnce: true });
    const client = new BringClient({ email: 'a@b.de', password: 'x', fetch: server.fetchFn });
    await client.login();
    const items = await client.items('list-home');
    expect(items.purchase.map((i) => i.name)).toEqual(['Milch', 'Brot']);
    expect(server.seen.filter((s) => s.url.endsWith('/v2/bringauth'))).toHaveLength(2);
  });

  it('meldet falsches Passwort verständlich', async () => {
    const client = new BringClient({ email: 'a@b.de', password: 'falsch', fetch: fakeBring({ loginStatus: 401 }).fetchFn });
    await expect(client.lists()).rejects.toThrow('Anmeldung bei Bring! abgelehnt');
  });

  it('übersteht unvollständige Antworten', () => {
    expect(parseListItems({ items: { purchase: [{ itemId: 'Käse' }, { foo: 1 }] } })).toEqual({ purchase: [{ uuid: '', name: 'Käse', spec: '' }], recently: [] });
    expect(parseListItems(null)).toEqual({ purchase: [], recently: [] });
  });
});

describe('Einkaufsliste im Dashboard', () => {
  it('zeigt die Liste, setzt Artikel drauf, hakt ab – und merkt sich, wer es war', async () => {
    const server = fakeBring();
    vi.stubGlobal('fetch', server.fetchFn);
    const t = await testApp({ modules: [bringModule], env: { BRING_EMAIL: 'liste1@example.org', BRING_PASSWORD: 'geheim', BRING_LIST: 'zuhause' } });
    const { anna, lena } = await withFamily(t);

    let data = (await t.app.inject({ url: '/api/modules/bring' })).json().data;
    expect(data.listName).toBe('Zuhause');
    expect(data.items.map((i: { name: string; spec: string }) => `${i.name}|${i.spec}`)).toEqual(['Milch|2 Liter', 'Brot|']);
    // „Milch“ steht schon drauf → nicht bei „Zuletzt gekauft“
    expect(data.recently).toEqual([{ name: 'Eier', spec: '10 Stück' }]);

    // Ohne Anmeldung geht nichts
    expect((await t.app.inject({ method: 'POST', url: '/api/bring/items', payload: { name: 'Käse' } })).statusCode).toBe(401);

    const added = await t.app.inject({ method: 'POST', url: '/api/bring/items', headers: { cookie: lena }, payload: { name: 'Käse', spec: 'Gouda' } });
    expect(added.statusCode).toBe(201);
    data = (await t.app.inject({ url: '/api/modules/bring' })).json().data;
    const kaese = data.items.find((i: { name: string }) => i.name === 'Käse');
    expect(kaese.spec).toBe('Gouda');
    expect(kaese.addedBy.name).toBe('Lena');

    const done = await t.app.inject({ method: 'POST', url: '/api/bring/items/done', headers: { cookie: anna }, payload: { uuid: 'u-milch', name: 'Milch', spec: '2 Liter' } });
    expect(done.statusCode).toBe(200);
    data = (await t.app.inject({ url: '/api/modules/bring' })).json().data;
    expect(data.items.map((i: { name: string }) => i.name)).toEqual(['Brot', 'Käse']);

    const audit = (await t.app.inject({ url: '/api/audit?module=bring', headers: { cookie: anna } })).json();
    const summaries = audit.map((e: { summary: string }) => e.summary);
    expect(summaries).toContain('Lena hat „Käse (Gouda)“ auf die Einkaufsliste gesetzt');
    expect(summaries).toContain('Anna hat „Milch“ eingekauft');
    await t.close();
  });

  it('meldet Bring!-Ausfälle mit verständlicher Meldung', async () => {
    vi.stubGlobal('fetch', (async () => {
      throw new Error('offline');
    }) as typeof fetch);
    const t = await testApp({ modules: [bringModule], env: { BRING_EMAIL: 'liste2@example.org', BRING_PASSWORD: 'geheim' } });
    const { anna } = await withFamily(t);
    expect((await t.app.inject({ url: '/api/modules/bring' })).json().message).toBe('Bring! ist nicht erreichbar.');
    const res = await t.app.inject({ method: 'POST', url: '/api/bring/items', headers: { cookie: anna }, payload: { name: 'Käse' } });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe('Bring! ist nicht erreichbar.');
    await t.close();
  });
});
