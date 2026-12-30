import type Database from 'better-sqlite3';

export const version = 129;
export const description = 'runs: the worktree before read-only steps; sessions: a step conversation without the tools that write files';

export function up(db: Database.Database): void {
  db.exec(`
    ALTER TABLE runs ADD COLUMN read_only_baseline TEXT;
    ALTER TABLE sessions ADD COLUMN no_file_tools INTEGER NOT NULL DEFAULT 0;
  `);
}
