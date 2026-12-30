import type Database from 'better-sqlite3';

export const version = 128;
export const description = 'The number of each wait for an execution approval';

export function up(db: Database.Database): void {
  // Counted up each time a run begins to wait, so that an answer can be told to belong to this wait. 0: an earlier one.
  db.exec('ALTER TABLE runs ADD COLUMN approval_round INTEGER NOT NULL DEFAULT 0');
}
