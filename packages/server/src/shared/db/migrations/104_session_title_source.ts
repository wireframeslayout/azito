import type Database from 'better-sqlite3';

export const version = 104;
export const description = 'What the name of a chat came from: its first message, a generated title, or the user';

export function up(db: Database.Database): void {
  // `first_message` / `generated` / `user`. NULL: as `user`, so a name that was there before is never changed by itself.
  // The trigger is for an older hub that opens this database: it writes `title` alone, and what it wrote is the user's.
  db.exec(`
    ALTER TABLE sessions ADD COLUMN title_source TEXT;
    CREATE TRIGGER sessions_title_by_user AFTER UPDATE OF title ON sessions
    WHEN OLD.title_source IS NOT NULL AND NEW.title_source IS OLD.title_source AND NEW.title IS NOT OLD.title
    BEGIN
      UPDATE sessions SET title_source = 'user' WHERE id = NEW.id;
    END;
  `);
}
