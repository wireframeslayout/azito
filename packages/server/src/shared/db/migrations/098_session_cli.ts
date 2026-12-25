import type Database from 'better-sqlite3';

export const version = 98;
export const description = 'A conversation opened in the terminal: its window, and the conversation the window is in';

export function up(db: Database.Database): void {
  // The conversation the CLI in that window last said it is in: it differs from the row's own after `/clear` or a resume
  // of another one. Kept here so that it is still known when the window's row is gone.
  db.exec('ALTER TABLE sessions ADD COLUMN cli_session_id TEXT');
  // One window holds one conversation.
  db.exec('CREATE UNIQUE INDEX idx_sessions_window ON sessions(window_id) WHERE window_id IS NOT NULL');
  // Whatever records the session of a window (the hooks) is seen here, without that code knowing about conversations.
  db.exec(`
    CREATE TRIGGER sessions_cli_conversation AFTER UPDATE OF agent_session_id ON windows
    WHEN NEW.agent_session_id IS NOT NULL
    BEGIN
      UPDATE sessions SET cli_session_id = NEW.agent_session_id WHERE window_id = NEW.id AND owner = 'cli';
    END
  `);
}
