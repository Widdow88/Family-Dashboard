import { buildApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { openDatabase } from '../server/db/database.ts';
import type { DashboardModule } from '../server/core/module.ts';
import { birthdaysModule } from '../server/modules/birthdays/index.ts';
import { countdownsModule } from '../server/modules/countdowns/index.ts';
import { quoteModule } from '../server/modules/quote/index.ts';

export function testConfig(overrides: Record<string, string> = {}) {
  return loadConfig({ DATA_DIR: '/nonexistent-test-dir', TZ: 'Europe/Berlin', ...overrides });
}

/** App mit In-Memory-Datenbank und fester Uhrzeit, ohne Netzwerk-Module. */
export async function testApp(options: { now?: Date; modules?: DashboardModule<any>[] } = {}) {
  let current = options.now ?? new Date('2026-12-20T10:00:00Z');
  const db = openDatabase(':memory:');
  const built = await buildApp({
    config: testConfig(),
    db,
    now: () => current,
    modules: options.modules ?? [countdownsModule, birthdaysModule, quoteModule],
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
