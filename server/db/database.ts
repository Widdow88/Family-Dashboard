import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrations } from './migrations.ts';

export type Db = DatabaseSync;

/** Öffnet die SQLite-Datenbank (oder ":memory:") und spielt fehlende Migrationen ein. */
export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  let version = row?.version ?? 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();

  for (const [index, sql] of migrations.entries()) {
    const target = index + 1;
    if (target <= version) continue;
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('UPDATE schema_version SET version = ?').run(target);
      db.exec('COMMIT');
      version = target;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/** Führt fn in einer Transaktion aus. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
