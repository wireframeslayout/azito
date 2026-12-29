import type Database from 'better-sqlite3';

export const version = 121;
export const description = 'Held answers: kept for a few seconds before they are given';

export function up(db: Database.Database): void {
  // No foreign key to what is answered: each source has a table of its own. `answer` and `title` are null once nothing
  // needs them; `send_at` is in milliseconds.
  db.exec(`
    CREATE TABLE held_answers (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      item_id TEXT NOT NULL,
      rev TEXT NOT NULL,
      title TEXT,
      answer TEXT,
      answer_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('held', 'sending', 'sent', 'cancelled', 'returned', 'closed')),
      reason_code TEXT,
      reason TEXT,
      send_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_at TEXT
    )
  `);
  db.exec("CREATE UNIQUE INDEX idx_held_answers_pending ON held_answers(source, item_id) WHERE state IN ('held', 'sending')");
  // The ID of the held answer a request was answered with: the same one is taken once.
  db.exec('ALTER TABLE pending_requests ADD COLUMN answer_id TEXT');
}
