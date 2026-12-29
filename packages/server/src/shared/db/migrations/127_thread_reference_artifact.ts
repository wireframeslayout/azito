import type Database from 'better-sqlite3';

export const version = 127;
export const description = 'thread references marked as artifacts';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE thread_references ADD COLUMN artifact INTEGER NOT NULL DEFAULT 0 CHECK (artifact IN (0, 1))');
}
