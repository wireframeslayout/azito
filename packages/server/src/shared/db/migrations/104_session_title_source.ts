import type Database from 'better-sqlite3';

export const version = 104;
export const description = 'What the name of a chat came from: its first message, a generated title, or the user';

export function up(db: Database.Database): void {
  // `first_message` / `generated` / `user`. NULL: as `user`, so a name that was there before is never changed by itself.
  db.exec('ALTER TABLE sessions ADD COLUMN title_source TEXT');
}
