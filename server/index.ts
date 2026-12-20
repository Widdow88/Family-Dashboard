import { chownSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, type Config } from './config.ts';
import { openDatabase } from './db/database.ts';
import { buildApp } from './app.ts';

/**
 * Unraid startet Container oft als root. Dann gehört /data dem Benutzer PUID:PGID
 * (Standard 99:100 = nobody:users) und der Prozess gibt seine root-Rechte ab.
 */
function dropPrivileges(config: Config): void {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const uid = config.puid ?? 99;
  const gid = config.pgid ?? 100;
  mkdirSync(config.dataDir, { recursive: true });
  const chownTree = (path: string) => {
    chownSync(path, uid, gid);
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) chownTree(child);
      else chownSync(child, uid, gid);
    }
  };
  chownTree(config.dataDir);
  process.setgid!(gid);
  process.setuid!(uid);
}

const config = loadConfig();
process.env.TZ = config.timeZone;
dropPrivileges(config);

const db = openDatabase(join(config.dataDir, 'dashboard.sqlite'));
const { app, registry } = await buildApp({
  config,
  db,
  logger: { level: process.env.LOG_LEVEL || 'info' },
});

await app.listen({ port: config.port, host: config.host });
void registry.start();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    app.log.info(`${signal} empfangen, fahre herunter`);
    await app.close();
    db.close();
    process.exit(0);
  });
}
