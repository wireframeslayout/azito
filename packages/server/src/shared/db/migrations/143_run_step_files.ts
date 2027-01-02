import type Database from 'better-sqlite3';

export const version = 143;
export const description = 'run_steps.push_base / files / untracked_files: what a push step added and left out, and what a read-only step found changed; run_item_attempts.fix_again';

/**
 * The columns of `run_steps` are null where nothing is known, as for every row written before. `fix_again`: a person asked
 * for the fix of a conflict to be made again after this attempt.
 */
export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_steps ADD COLUMN push_base TEXT');
  db.exec('ALTER TABLE run_steps ADD COLUMN files TEXT');
  db.exec('ALTER TABLE run_steps ADD COLUMN untracked_files TEXT');
  db.exec('ALTER TABLE run_item_attempts ADD COLUMN fix_again INTEGER NOT NULL DEFAULT 0');
}
