import type Database from 'better-sqlite3';

export const version = 138;
export const description = 'run_steps.batch_head / run_items.seen_head / run_item_attempts.conflict_files, remerge_asked: merging a batch';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_steps ADD COLUMN batch_head TEXT');
  db.exec('ALTER TABLE run_items ADD COLUMN seen_head TEXT');
  db.exec('ALTER TABLE run_item_attempts ADD COLUMN conflict_files TEXT');
  db.exec('ALTER TABLE run_item_attempts ADD COLUMN remerge_asked INTEGER NOT NULL DEFAULT 0');
}
