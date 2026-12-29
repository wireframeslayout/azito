import type Database from 'better-sqlite3';

export const version = 114;
export const description = 'Chats: what a CLI window may have scheduled in a conversation';

export function up(db: Database.Database): void {
  // `cli_record_offset`: where the record ended when the CLI was given the conversation; null: not known.
  // `schedules_unknown`: there may be schedules no runner has been told of. 113 belongs to another change.
  db.exec(`
    ALTER TABLE sessions ADD COLUMN cli_record_offset INTEGER;
    ALTER TABLE sessions ADD COLUMN schedules_unknown INTEGER NOT NULL DEFAULT 0;
  `);
}
