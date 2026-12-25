import type Database from 'better-sqlite3';

export const version = 98;
export const description = 'A conversation opened in the terminal: its window, and the conversation the window is in';

export function up(db: Database.Database): void {
  // A conversation is its ID and the configuration folder it is kept in. `cli_window`: the name of the window it is opened
  // in, written before the window is made, so that a window whose making the hub did not see is found by it. `cli_opened`:
  // a CLI was there. `cli_session_id` / `cli_config_dir`: the conversation that CLI last said it is in (another one after
  // `/clear` or a resume); kept here so that it is known when the window's row is gone. NULL: it has not said.
  db.exec('ALTER TABLE sessions ADD COLUMN cli_window TEXT');
  db.exec('ALTER TABLE sessions ADD COLUMN cli_opened INTEGER NOT NULL DEFAULT 0');
  db.exec('ALTER TABLE sessions ADD COLUMN cli_session_id TEXT');
  db.exec('ALTER TABLE sessions ADD COLUMN cli_config_dir TEXT');
  db.exec('ALTER TABLE session_conversations ADD COLUMN config_dir TEXT');
  // The conversations (ID and folder, a JSON list) known to have had a file: a start that finds none for one of them is
  // refused, not made a new one.
  db.exec('ALTER TABLE sessions ADD COLUMN seen_conversations TEXT');
  // One window holds one conversation.
  db.exec('CREATE UNIQUE INDEX idx_sessions_window ON sessions(window_id) WHERE window_id IS NOT NULL');
  // Whatever records the session of a window (the hooks) is seen here, without that code knowing about conversations.
  db.exec(`
    CREATE TRIGGER sessions_cli_conversation AFTER UPDATE OF agent_session_id ON windows
    WHEN NEW.agent_session_id IS NOT NULL
    BEGIN
      UPDATE sessions SET cli_session_id = NEW.agent_session_id, cli_config_dir = NEW.claude_config_dir
      WHERE window_id = NEW.id AND owner = 'cli';
    END
  `);
}
