import type Database from 'better-sqlite3';

export const version = 112;
export const description = 'The terminal windows each conversation has been open in: their attachments stay readable after the window is gone';

export function up(db: Database.Database): void {
  // No reference to `windows`: a closed window loses its row, and what was attached in it is still part of the conversation.
  db.exec(`
    CREATE TABLE session_windows (
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      window_id INTEGER NOT NULL,
      PRIMARY KEY (session_id, window_id)
    );
    CREATE INDEX idx_session_windows_window ON session_windows(window_id);
    INSERT INTO session_windows (session_id, window_id) SELECT id, window_id FROM sessions WHERE window_id IS NOT NULL;
  `);
}
