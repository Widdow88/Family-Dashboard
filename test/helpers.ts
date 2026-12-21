import type { Fetch } from '../server/notifications/index.ts';
import type { PushFetch } from '../server/notifications/webpush.ts';
import { buildApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { openDatabase } from '../server/db/database.ts';
import type { DashboardModule } from '../server/core/module.ts';
import { birthdaysModule } from '../server/modules/birthdays/index.ts';
import { countdownsModule } from '../server/modules/countdowns/index.ts';
import { quoteModule } from '../server/modules/quote/index.ts';
import { todosModule } from '../server/modules/todos/index.ts';
import { notesModule } from '../server/modules/notes/index.ts';

export function testConfig(overrides: Record<string, string> = {}) {
  return loadConfig({ DATA_DIR: '/nonexistent-test-dir', TZ: 'Europe/Berlin', ...overrides });
}

/** App mit In-Memory-Datenbank und fester Uhrzeit, ohne Netzwerk-Module. */
export async function testApp(
  options: { now?: Date; modules?: DashboardModule<any>[]; env?: Record<string, string>; notifyFetch?: Fetch; pushFetch?: PushFetch } = {},
) {
  let current = options.now ?? new Date('2026-12-20T10:00:00Z');
  const db = openDatabase(':memory:');
  const built = await buildApp({
    config: testConfig(options.env),
    db,
    now: () => current,
    modules: options.modules ?? [todosModule, notesModule, countdownsModule, birthdaysModule, quoteModule],
    notifyFetch: options.notifyFetch,
    pushFetch: options.pushFetch,
  });
  await built.registry.start();
  return {
    ...built,
    db,
    setNow: (d: Date) => (current = d),
    async close() {
      await built.app.close();
      db.close();
    },
  };
}

/** Liest das Sitzungs-Cookie aus einer Antwort. */
export function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const header = String(res.headers['set-cookie'] ?? '');
  return header.split(';')[0];
}

/** Legt Anna (Admin) und Lena (Mitglied) an und gibt beide Sitzungs-Cookies zurück. */
export async function withFamily(t: Awaited<ReturnType<typeof testApp>>) {
  const anna = cookieFrom(await t.app.inject({ method: 'POST', url: '/api/auth/setup', payload: { name: 'Anna', pin: '1234' } }));
  const lenaUser = (await t.app.inject({ method: 'POST', url: '/api/users', headers: { cookie: anna }, payload: { name: 'Lena', pin: '4321' } })).json();
  const lena = cookieFrom(await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { userId: lenaUser.id, pin: '4321' } }));
  return { anna, lena, lenaId: lenaUser.id as number };
}
