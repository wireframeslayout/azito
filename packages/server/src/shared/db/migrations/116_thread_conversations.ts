import type Database from 'better-sqlite3';

export const version = 116;
export const description = 'Threads and their conversations: where a thread came from, a title that follows the main conversation';

export function up(db: Database.Database): void {
  // `thread_origin`: NULL for a task made as before; `chat` / `thread` for a row the task list shows only once it has a run.
  // `archived_with_thread`: the conversation was archived along with its thread.
  // A conversation's name is written in several places, so the thread's follows it by trigger.
  db.exec(`
    ALTER TABLE tasks ADD COLUMN thread_origin TEXT;
    ALTER TABLE tasks ADD COLUMN title_from_main INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN archived_with_thread INTEGER NOT NULL DEFAULT 0;
    CREATE TRIGGER threads_title_from_main AFTER UPDATE OF title ON sessions
    WHEN NEW.title IS NOT OLD.title
    BEGIN
      UPDATE tasks SET title = COALESCE(NEW.title, '') WHERE main_session_id = NEW.id AND title_from_main = 1;
    END;
    CREATE INDEX idx_sessions_task ON sessions(task_id);
  `);
}
