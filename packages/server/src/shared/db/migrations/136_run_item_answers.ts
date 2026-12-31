import type Database from 'better-sqlite3';

export const version = 136;
export const description = 'run_items: the ID of the answer a person gave about an item';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_items ADD COLUMN decision_answer_id TEXT');
}
