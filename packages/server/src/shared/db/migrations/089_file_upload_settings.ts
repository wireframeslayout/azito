import type Database from 'better-sqlite3';

export const version = 89;
export const description = 'Add the size limit of uploads from the file explorer';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE file_upload_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      max_file_size INTEGER NOT NULL
    )
  `);
  db.prepare('INSERT INTO file_upload_settings (id, max_file_size) VALUES (1, ?)').run(100 * 1024 * 1024);
}
