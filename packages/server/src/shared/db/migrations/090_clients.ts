import type Database from 'better-sqlite3';

export const version = 90;
export const description = 'Registered clients (devices) and their hashed tokens';

export function up(db: Database.Database): void {
  // AUTOINCREMENT: an id is part of the token and of the audit trail, so it is never handed out twice.
  db.exec(`
    CREATE TABLE clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      scope TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      revoked_at TEXT
    )
  `);
  db.exec(`
    CREATE TABLE client_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      issued_at TEXT NOT NULL DEFAULT (datetime('now')),
      revoked_at TEXT,
      revoke_reason TEXT
    )
  `);
  db.exec('CREATE INDEX idx_client_tokens_client_id ON client_tokens(client_id)');
  db.exec('CREATE UNIQUE INDEX idx_client_tokens_hash ON client_tokens(token_hash)');
}
