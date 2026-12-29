import type Database from 'better-sqlite3';

export const version = 120;
export const description = 'Actions: the ledger of confirmations and to-dos of a thread';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL UNIQUE,
      thread_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
      session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK (kind IN ('confirm', 'todo')),
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      options TEXT NOT NULL,
      recommended TEXT,
      evidence TEXT NOT NULL,
      irreversible INTEGER NOT NULL CHECK (irreversible IN (0, 1)),
      blocks TEXT,
      rev INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered', 'done', 'withdrawn')),
      answer TEXT,
      answer_id TEXT,
      withdrawn_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      answered_at TEXT,
      delivered_at TEXT
    )
  `);
  db.exec('CREATE INDEX idx_actions_state ON actions(state, id)');
  db.exec('CREATE INDEX idx_actions_thread ON actions(thread_id, id)');
}
