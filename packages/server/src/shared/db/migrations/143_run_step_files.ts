import type Database from 'better-sqlite3';

export const version = 143;
export const description = 'run_steps.push_base / files / untracked_files: what a push step added and left out, and what a read-only step found changed';

/** All three are null where nothing is known, as for every row written before. */
export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_steps ADD COLUMN push_base TEXT');
  db.exec('ALTER TABLE run_steps ADD COLUMN files TEXT');
  db.exec('ALTER TABLE run_steps ADD COLUMN untracked_files TEXT');
}
