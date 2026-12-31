import type Database from 'better-sqlite3';

export const version = 134;
export const description = 'run_items / run_item_attempts: the sub-threads a threads step of a workflow run carries out';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE run_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_step_id INTEGER NOT NULL REFERENCES run_steps(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      thread_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      after_json TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'merging', 'confirm', 'done', 'skipped')),
      reason TEXT,
      carried_from INTEGER REFERENCES run_items(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT,
      UNIQUE (run_step_id, seq),
      UNIQUE (run_step_id, thread_id)
    );
    -- A sub-thread belongs to one batch at a time: until its item has ended, whatever the state it ended in.
    CREATE UNIQUE INDEX idx_run_items_unended_thread ON run_items(thread_id) WHERE ended_at IS NULL;
    CREATE INDEX idx_run_items_thread ON run_items(thread_id);
    CREATE INDEX idx_run_items_carried_from ON run_items(carried_from);

    CREATE TABLE run_item_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES run_items(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('work', 'fix')),
      start_request_id TEXT NOT NULL,
      child_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
      base_commit TEXT,
      merge_into TEXT,
      merge_from TEXT,
      merged_commit TEXT,
      stop_pending INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT,
      UNIQUE (item_id, number)
    );
    CREATE UNIQUE INDEX idx_run_item_attempts_request ON run_item_attempts(start_request_id);
    CREATE INDEX idx_run_item_attempts_child_run ON run_item_attempts(child_run_id);
  `);
}
