import type Database from 'better-sqlite3';

export const version = 110;
export const description = 'run_steps: one row per request of a workflow step to one partner';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE run_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      step_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      lane INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('running', 'confirm', 'done', 'failed', 'cancelled')),
      profile TEXT,
      reason TEXT,
      summary TEXT,
      comment TEXT,
      caused_by INTEGER REFERENCES run_steps(id) ON DELETE SET NULL,
      session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
      command_id TEXT,
      answered_question_id TEXT,
      delivering_answer TEXT,
      started_at TEXT,
      ended_at TEXT,
      UNIQUE (run_id, step_id, attempt, lane)
    );
    CREATE INDEX idx_run_steps_caused_by ON run_steps(caused_by);
    CREATE INDEX idx_run_steps_session_id ON run_steps(session_id);
  `);
}
