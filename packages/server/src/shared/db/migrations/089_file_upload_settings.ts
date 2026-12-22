import type Database from 'better-sqlite3';

export const version = 89;
export const description = 'Add the size limit of uploads from the file explorer and the record of their staging files';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE file_upload_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      max_file_size INTEGER NOT NULL
    )
  `);
  // The staging files this hub made and has not seen go away. Only what is recorded here is ever cleaned up.
  db.exec(`
    CREATE TABLE upload_staging (
      server_name TEXT NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY (server_name, path)
    )
  `);
  db.prepare('INSERT INTO file_upload_settings (id, max_file_size) VALUES (1, ?)').run(100 * 1024 * 1024);
}
