import type Database from 'better-sqlite3';

export const version = 132;
export const description = 'run_steps: whether the conversation of a called-off step is still to be seen to have stopped';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE run_steps ADD COLUMN stop_pending INTEGER NOT NULL DEFAULT 0');
}
