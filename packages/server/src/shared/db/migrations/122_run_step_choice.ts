import type Database from 'better-sqlite3';

export const version = 122;
export const description = 'run_steps: the answer of an evaluate step';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_steps ADD COLUMN choice TEXT');
}
