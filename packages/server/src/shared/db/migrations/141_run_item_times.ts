import type Database from 'better-sqlite3';

export const version = 141;
export const description = 'run_items.skipped_at / run_item_attempts.merged_at: when a sub-thread of a batch was gone on without, or taken in';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_items ADD COLUMN skipped_at TEXT');
  db.exec('ALTER TABLE run_item_attempts ADD COLUMN merged_at TEXT');
}
