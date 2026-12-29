import type Database from 'better-sqlite3';

export const version = 119;
export const description = 'thread notes and recent versions';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE thread_notes (
      thread_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      updated_by_kind TEXT NOT NULL CHECK (updated_by_kind IN ('operator', 'session')),
      updated_by_id INTEGER,
      updated_at TEXT NOT NULL,
      CHECK ((updated_by_kind = 'operator' AND updated_by_id IS NULL) OR (updated_by_kind = 'session' AND updated_by_id IS NOT NULL))
    );
    CREATE TABLE thread_note_versions (
      thread_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK (version >= 1),
      body TEXT NOT NULL,
      updated_by_kind TEXT NOT NULL CHECK (updated_by_kind IN ('operator', 'session')),
      updated_by_id INTEGER,
      updated_at TEXT NOT NULL,
      CHECK ((updated_by_kind = 'operator' AND updated_by_id IS NULL) OR (updated_by_kind = 'session' AND updated_by_id IS NOT NULL)),
      PRIMARY KEY (thread_id, version)
    );
  `);
}
