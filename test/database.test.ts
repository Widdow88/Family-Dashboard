import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../server/db/database.ts';
import { migrations } from '../server/db/migrations.ts';

describe('Datenbank-Migrationen', () => {
  it('aktualisiert eine bestehende Datenbank aus Etappe 1, ohne Daten zu verlieren', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fd-'));
    const path = join(dir, 'dashboard.sqlite');
    try {
      // Stand nach Etappe 1: nur Migration 1, mit einem Countdown
      const old = new DatabaseSync(path);
      old.exec('CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1);');
      old.exec(migrations[0]);
      old.exec("INSERT INTO countdowns (title, date, created_at, updated_at) VALUES ('Urlaub', '2027-07-20', 'x', 'x')");
      old.close();

      const db = openDatabase(path);
      expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(migrations.length);
      expect(db.prepare('SELECT title FROM countdowns').all()).toEqual([{ title: 'Urlaub' }]);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('todos', 'notes') ORDER BY name").all()).toEqual([
        { name: 'notes' },
        { name: 'todos' },
      ]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
