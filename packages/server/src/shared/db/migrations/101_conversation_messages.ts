import type Database from 'better-sqlite3';

export const version = 101;
export const description = 'Messages between conversations: the ledger and each conversation\'s switch';

export function up(db: Database.Database): void {
  // The switch of a chat and of a terminal window: only two conversations with it on may write to each other.
  db.exec('ALTER TABLE sessions ADD COLUMN messaging_enabled INTEGER NOT NULL DEFAULT 0');
  db.exec('ALTER TABLE windows ADD COLUMN messaging_enabled INTEGER NOT NULL DEFAULT 0');
  // Whether a turn's message was typed by a person (`typed`) or is a notice from another conversation (`notice`).
  // Persisted so a notice's kind, including one continued after a broken turn, survives a restart.
  db.exec("ALTER TABLE session_turns ADD COLUMN turn_kind TEXT NOT NULL DEFAULT 'typed'");
  // What one conversation sent another. `notice_id` is the command ID the receiver's agent is given it under: the same
  // one after a restart, so the agent receives it at most once. `created_at` is UTC; the rest as in the rest of the hub.
  db.exec(`
    CREATE TABLE conversation_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      reply_to TEXT,
      from_number INTEGER NOT NULL,
      to_number INTEGER NOT NULL,
      requested_to_number INTEGER NOT NULL,
      from_name TEXT NOT NULL,
      body TEXT NOT NULL,
      notice_id TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      notified_at TEXT,
      read_at TEXT
    )
  `);
  db.exec('CREATE INDEX idx_conversation_messages_target ON conversation_messages(to_number, state)');
  db.exec('CREATE INDEX idx_conversation_messages_thread ON conversation_messages(thread_id, created_at)');
}
