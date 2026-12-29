import type Database from 'better-sqlite3';

export const version = 115;
export const description = 'What a SessionStart hook last said of the Claude Code in a window: its conversation and folder';

export function up(db: Database.Database): void {
  db.exec('ALTER TABLE windows ADD COLUMN claude_reported_session TEXT');
}
