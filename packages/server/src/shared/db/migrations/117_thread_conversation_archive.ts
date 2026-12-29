import type Database from 'better-sqlite3';

export const version = 117;
export const description = 'Thread archive and conversations: restoring a thread restores what was archived with it';

/** A chat's thread with nothing left in it: no run, no active subthread, and conversations that are all archived. */
const EMPTY_CHAT_THREADS = `
  t.thread_origin = 'chat' AND t.archived_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND c.archived_at IS NULL)
  AND EXISTS (SELECT 1 FROM sessions s WHERE s.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.task_id = t.id AND s.archived_at IS NULL)
`;

export function up(db: Database.Database): void {
  // The mark of a thread comes off in several places, so its conversations follow by trigger.
  db.exec(`
    CREATE TRIGGER threads_restore_conversations AFTER UPDATE OF archived_at ON tasks
    WHEN OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL
    BEGIN
      UPDATE sessions SET archived_at = NULL, archived_with_thread = 0 WHERE task_id = NEW.id AND archived_with_thread = 1;
    END;
    UPDATE sessions SET archived_with_thread = 1 WHERE id IN (
      SELECT (SELECT s.id FROM sessions s WHERE s.task_id = t.id AND s.for_step = 0 ORDER BY s.archived_at DESC, s.id DESC LIMIT 1)
      FROM tasks t WHERE ${EMPTY_CHAT_THREADS}
    );
    UPDATE tasks AS t SET archived_at = datetime('now') WHERE ${EMPTY_CHAT_THREADS};
  `);
}
