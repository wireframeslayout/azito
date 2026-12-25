import type Database from 'better-sqlite3';

export const version = 96;
export const description = 'One-time pairing codes for registering a client';

export function up(db: Database.Database): void {
  // Only the hash is kept. `closed_at` is set once: used, replaced by a newer code, or given up after too many wrong entries.
  db.exec(`
    CREATE TABLE pairing_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code_hash TEXT NOT NULL,
      scope TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      closed_at INTEGER,
      closed_reason TEXT,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL
    )
  `);
}
