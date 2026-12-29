import type Database from 'better-sqlite3';

export const version = 106;
export const description = 'How a message reached its conversation: chat or terminal';

export function up(db: Database.Database): void {
  // `chat` / `terminal`. NULL for messages notified before this column existed.
  db.exec('ALTER TABLE conversation_messages ADD COLUMN notified_via TEXT');
}
