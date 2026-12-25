import type Database from 'better-sqlite3';

export const version = 92;
export const description = 'Questions and permission requests of headless conversations';

export function up(db: Database.Database): void {
  // open -> answered (not with claude yet) -> delivered, or -> expired (with why). What was asked and answered is text of
  // the conversation: it is kept only until the request is closed (the transcript is the record).
  db.exec(`
    CREATE TABLE pending_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      turn_id INTEGER REFERENCES session_turns(id) ON DELETE SET NULL,
      generation INTEGER NOT NULL,
      runner_instance INTEGER NOT NULL,
      request_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      input TEXT,
      suggestions TEXT,
      response TEXT,
      state TEXT NOT NULL,
      reason TEXT,
      announced INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      answered_at TEXT,
      closed_at TEXT,
      UNIQUE (session_id, request_id)
    )
  `);
  // What the user allowed "for this conversation": kept here so that it outlives the process of claude.
  db.exec('ALTER TABLE sessions ADD COLUMN permission_grants TEXT');
}
