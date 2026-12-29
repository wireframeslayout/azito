import type Database from 'better-sqlite3';

export const version = 109;
export const description = 'Forked chats: where a conversation was forked from, and the request that made it';

export function up(db: Database.Database): void {
  // `fork_source` (JSON) stays when the row of the source is gone. 107 and 108 belong to other changes.
  db.exec(`
    ALTER TABLE sessions ADD COLUMN forked_from_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL;
    ALTER TABLE sessions ADD COLUMN fork_source TEXT;
    ALTER TABLE sessions ADD COLUMN fork_request_id TEXT;
    CREATE UNIQUE INDEX idx_sessions_fork_request ON sessions(fork_request_id) WHERE fork_request_id IS NOT NULL;
    CREATE INDEX idx_sessions_forked_from ON sessions(forked_from_session_id) WHERE forked_from_session_id IS NOT NULL;
  `);
}
