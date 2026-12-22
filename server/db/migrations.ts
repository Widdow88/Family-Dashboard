/**
 * Datenbank-Migrationen. Niemals bestehende Einträge ändern, nur neue anhängen.
 * Zeitstempel werden als ISO-8601 (UTC) gespeichert.
 */
export const migrations: string[] = [
  // 1: Benutzer, Sitzungen, Änderungsprotokoll, Countdowns, Geburtstage
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL,
    avatar TEXT,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    pin_hash TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name TEXT,
    module TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'login', 'logout')),
    entity_id INTEGER,
    summary TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT
  );
  CREATE INDEX audit_log_at ON audit_log(at DESC);

  CREATE TABLE countdowns (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    emoji TEXT,
    created_at TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE birthdays (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
    year INTEGER,
    note TEXT,
    created_at TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  `,

  // 2: To-Dos und Familien-Pinnwand
  `
  CREATE TABLE todos (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    note TEXT,
    assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    due_date TEXT,
    done_at TEXT,
    done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX todos_open ON todos(done_at, due_date);

  CREATE TABLE notes (
    id INTEGER PRIMARY KEY,
    text TEXT NOT NULL,
    color TEXT NOT NULL,
    expires_on TEXT,
    created_at TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  `,

  // 3: Energie – Tageszähler, aus den Fronius-Livewerten aufsummiert
  `
  CREATE TABLE energy_days (
    date TEXT PRIMARY KEY,
    pv_wh REAL NOT NULL DEFAULT 0,
    load_wh REAL NOT NULL DEFAULT 0,
    import_wh REAL NOT NULL DEFAULT 0,
    export_wh REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  `,

  // 4: Bring! – wer hat einen Artikel über das Dashboard auf die Liste gesetzt?
  //    (Bring! selbst kennt nur das gemeinsame Konto.)
  `
  CREATE TABLE bring_items (
    uuid TEXT PRIMARY KEY,
    list_uuid TEXT NOT NULL,
    name TEXT NOT NULL,
    added_at TEXT NOT NULL,
    added_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  `,

  // 5: Eigene Ansicht pro Benutzer (Reihenfolge und ausgeblendete Kacheln, JSON)
  `
  ALTER TABLE users ADD COLUMN layout TEXT;
  `,

  // 6: Erinnerungen aufs Handy (ntfy): Einstellungen pro Benutzer und was schon verschickt wurde
  `
  CREATE TABLE notification_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    topic TEXT NOT NULL UNIQUE,
    rules TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE notification_log (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    date TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (user_id, kind, date)
  );
  `,

  // 7: To-Dos mit Uhrzeit und Erinnerungen (Minuten vorher, JSON-Liste), dazu was schon verschickt wurde
  `
  ALTER TABLE todos ADD COLUMN due_time TEXT;
  ALTER TABLE todos ADD COLUMN reminders TEXT;
  CREATE TABLE todo_reminder_log (
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    offset_min INTEGER NOT NULL,
    due_at TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (todo_id, offset_min, due_at)
  );
  `,

  // 8: Türklingel – wann es geklingelt hat (Bild liegt als <id>.jpg im Datenordner unter doorbell/)
  `
  CREATE TABLE doorbell_rings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    photo INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX doorbell_rings_at ON doorbell_rings (at);
  `,

  // 9: Unterwegs-Zugang (freigeschaltete Geräte, Einmal-Codes), Mitteilungen in der App (Web-Push), App-Einstellungen
  `
  ALTER TABLE sessions ADD COLUMN remote INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE remote_codes (
    code_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    -- Sitzung des Geräts: endet sie (abgemeldet, gesperrt, abgelaufen), bekommt es keine Mitteilungen mehr
    session_hash TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,

  // 10: Zuhause – Garagentor, Leinwand, Schalter (Shelly im Heimnetz) und automatisches Schließen am Abend
  `
  CREATE TABLE home_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('switch', 'cover', 'garage')),
    host TEXT NOT NULL,
    channel INTEGER NOT NULL DEFAULT 0,
    -- Garagentor: Eingang mit dem Tor-Sensor (Reedkontakt), auf diesem oder einem anderen Shelly
    sensor_host TEXT,
    sensor_input INTEGER,
    -- 0: Eingang an = geschlossen, 1: Eingang an = offen
    sensor_invert INTEGER NOT NULL DEFAULT 0,
    -- Garagentor: um diese Uhrzeit („HH:MM“) prüfen und schließen, wenn offen; NULL = aus
    auto_close TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE home_auto_log (
    device_id INTEGER NOT NULL REFERENCES home_devices(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    result TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (device_id, day)
  );
  `,

  // 11: Wer die Seite „Zuhause“ sehen und bedienen darf (Eltern immer; andere nur, wenn freigeschaltet)
  `
  ALTER TABLE users ADD COLUMN home_access INTEGER NOT NULL DEFAULT 0;
  `,

  // 12: Tuya-Steckdosen lokal (Geräte-ID, lokaler Schlüssel aus dem Tuya-Entwicklerkonto, Protokollversion)
  `
  ALTER TABLE home_devices ADD COLUMN driver TEXT NOT NULL DEFAULT 'shelly';
  ALTER TABLE home_devices ADD COLUMN tuya_id TEXT;
  ALTER TABLE home_devices ADD COLUMN tuya_key TEXT;
  ALTER TABLE home_devices ADD COLUMN tuya_version TEXT;
  `,

  // 13: Leinwand: Lieblingsposition (0–100 %, wie in der Shelly-App), „Runter“ fährt nur bis dorthin
  `
  ALTER TABLE home_devices ADD COLUMN cover_position INTEGER;
  `,

  // 14: Schalter: Bereich (eigene Karte, z. B. „Lampen“) und Symbol (Lampe/Steckdose).
  // Startwerte aus dem Namen, im Dashboard jederzeit änderbar.
  `
  ALTER TABLE home_devices ADD COLUMN area TEXT;
  ALTER TABLE home_devices ADD COLUMN icon TEXT NOT NULL DEFAULT 'plug';
  UPDATE home_devices SET icon = 'lamp' WHERE kind = 'switch'
    AND (lower(name) LIKE '%lamp%' OR lower(name) LIKE '%licht%' OR lower(name) LIKE '%leucht%' OR lower(name) LIKE '%baum%');
  UPDATE home_devices SET area = '3D-Drucker' WHERE kind = 'switch'
    AND (lower(name) LIKE '%bambu%' OR lower(name) LIKE '%drucker%' OR lower(name) LIKE '%prusa%' OR lower(name) LIKE '%printer%');
  UPDATE home_devices SET area = 'Lampen' WHERE kind = 'switch' AND area IS NULL AND icon = 'lamp';
  `,
];
