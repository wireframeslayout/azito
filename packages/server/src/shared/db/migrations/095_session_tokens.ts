import type Database from 'better-sqlite3';

export const version = 95;
export const description = 'Conversation keys: what the agent of a headless conversation presents to the hub (MCP)';

export function up(db: Database.Database): void {
  // One row per start of a runner. Only the hash of the secret is kept. A row goes with its conversation (and so with its
  // project). AUTOINCREMENT: the id is part of the key, never used again.
  db.exec(`
    CREATE TABLE session_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL,
      runner_instance INTEGER NOT NULL,
      project_id INTEGER NOT NULL,
      server_name TEXT NOT NULL,
      secret_hash TEXT NOT NULL,
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      revoked_reason TEXT
    )
  `);
  db.exec('CREATE INDEX idx_session_tokens_session ON session_tokens(session_id)');
  // A key names its server: a server registered again under that name must not bring it back. A trigger, so that it happens
  // with the removal, whatever removes the row.
  db.exec(`
    CREATE TRIGGER session_tokens_server_removed AFTER DELETE ON servers
    BEGIN
      UPDATE session_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), revoked_reason = 'server_removed'
      WHERE server_name = OLD.name AND revoked_at IS NULL;
    END
  `);
}
