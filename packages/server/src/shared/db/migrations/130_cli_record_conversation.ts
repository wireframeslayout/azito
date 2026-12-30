import type Database from 'better-sqlite3';

export const version = 130;
export const description = 'Chats: which conversation the place a CLI began reading from is of';

export function up(db: Database.Database): void {
  // An earlier version changes the conversation and leaves `cli_record_offset` as it was.
  db.exec('ALTER TABLE sessions ADD COLUMN cli_record_conversation TEXT');
}
