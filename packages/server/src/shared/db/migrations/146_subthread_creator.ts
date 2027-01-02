import type Database from 'better-sqlite3';

export const version = 146;
export const description = 'tasks.created_by_session_id: the conversation that made a sub-thread';

/** NULL: not known, as for all that was made before and all that a screen or the API makes. */
export function up(db: Database.Database): void {
  db.exec('ALTER TABLE tasks ADD COLUMN created_by_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL');
}
