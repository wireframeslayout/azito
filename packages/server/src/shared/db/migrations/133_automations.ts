import type Database from 'better-sqlite3';

export const version = 133;
export const description = 'Automations: a workflow, what it works on and what starts it, on a thread of its own';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE automations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id INTEGER NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      workflow TEXT NOT NULL,
      default_profile TEXT NOT NULL,
      server_name TEXT,
      base_branch TEXT,
      trigger_json TEXT NOT NULL,
      target_json TEXT NOT NULL,
      max_parallel INTEGER NOT NULL,
      approved_fingerprint TEXT,
      enabled INTEGER NOT NULL DEFAULT 0,
      paused_reason TEXT,
      next_at TEXT,
      last_checked_at TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX idx_automations_project ON automations(project_id);

    CREATE TABLE automation_seen (
      automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      why TEXT NOT NULL,
      UNIQUE (automation_id, source_key)
    );

    CREATE TABLE automation_fires (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      automation_rev INTEGER NOT NULL,
      due_at TEXT,
      source_key TEXT,
      state TEXT NOT NULL,
      reason TEXT,
      input_json TEXT,
      input_hash TEXT,
      approved_hash TEXT,
      start_request_id TEXT,
      -- No foreign keys: the record stays when what it made is gone.
      child_thread_id INTEGER,
      run_id INTEGER,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT
    );
    CREATE INDEX idx_automation_fires_automation ON automation_fires(automation_id);

    -- A thread is put away in several places, so its automation is turned off by trigger.
    CREATE TRIGGER automations_off_with_thread AFTER UPDATE OF archived_at ON tasks
    WHEN NEW.archived_at IS NOT NULL
    BEGIN
      UPDATE automations SET enabled = 0, approved_fingerprint = NULL, next_at = NULL WHERE thread_id = NEW.id;
    END;
  `);
}
