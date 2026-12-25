import type Database from 'better-sqlite3';

export const version = 91;
export const description = 'Headless conversations: sessions, turns, commands, read positions and folder trust';

export function up(db: Database.Database): void {
  // owner / switching / generation / process_marker / window_id are for switching a conversation between the chat and the
  // CLI. Until that exists every row is a chat of generation 1. AUTOINCREMENT: an id names folders on disk, never reused.
  db.exec(`
    CREATE TABLE sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      server_name TEXT NOT NULL,
      harness TEXT NOT NULL,
      harness_session_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      config_dir TEXT,
      model TEXT,
      effort TEXT,
      permission_mode TEXT NOT NULL,
      owner TEXT NOT NULL DEFAULT 'chat',
      generation INTEGER NOT NULL DEFAULT 1,
      switching TEXT,
      process_marker TEXT,
      runner_instance INTEGER NOT NULL DEFAULT 0,
      window_id INTEGER REFERENCES windows(id) ON DELETE SET NULL,
      title TEXT,
      -- Why the conversation was stopped for good (the harness gave it an ID another row has).
      problem TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      archived_at TEXT
    )
  `);
  // One row per conversation, so that two rows can never both be allowed to write to it.
  db.exec("CREATE UNIQUE INDEX idx_sessions_conversation ON sessions(server_name, harness, IFNULL(config_dir, ''), harness_session_id)");
  // The IDs a conversation had before the harness gave it a new one (/clear). Their text stays where the harness keeps it.
  db.exec(`
    CREATE TABLE session_conversations (
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      harness_session_id TEXT NOT NULL,
      ended_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (session_id, harness_session_id)
    )
  `);
  // The id is the sender's (a UUID made by the screen): the same one is accepted once. An interrupt names the message it
  // stops and the runner it was meant for: it is delivered to those or it expires, never later.
  db.exec(`
    CREATE TABLE session_commands (
      id TEXT PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL,
      kind TEXT NOT NULL,
      body TEXT,
      body_hash TEXT,
      state TEXT NOT NULL,
      target_command_id TEXT,
      runner_instance INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      sent_at TEXT,
      received_at TEXT
    )
  `);
  db.exec(`
    CREATE TABLE session_turns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      command_id TEXT NOT NULL UNIQUE REFERENCES session_commands(id) ON DELETE CASCADE,
      state TEXT NOT NULL,
      reason TEXT,
      resolution TEXT,
      usage TEXT,
      notices TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      ended_at TEXT
    )
  `);
  db.exec('CREATE INDEX idx_session_turns_session ON session_turns(session_id, id)');
  db.exec(`
    CREATE TABLE session_cursors (
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (session_id, generation)
    )
  `);
  db.exec(`
    CREATE TABLE project_trust (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      server_name TEXT NOT NULL,
      real_path TEXT NOT NULL,
      trusted_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (project_id, server_name, real_path)
    )
  `);
}
