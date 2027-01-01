import type Database from 'better-sqlite3';

export const version = 136;
export const description = 'run_items.decision_answer_id: the answer a person gave; run_steps.stop_requested: a stop asked of a batch';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_items ADD COLUMN decision_answer_id TEXT');
  db.exec('ALTER TABLE run_steps ADD COLUMN stop_requested INTEGER NOT NULL DEFAULT 0');
}
