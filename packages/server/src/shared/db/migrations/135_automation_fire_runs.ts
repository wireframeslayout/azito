import type Database from 'better-sqlite3';

export const version = 135;
export const description = 'Automation fires: their number, the snapshot they start from, and how they ended';

export function up(db: Database.Database): void {
  db.exec(`
    ALTER TABLE automation_fires ADD COLUMN number INTEGER;
    ALTER TABLE automation_fires ADD COLUMN snapshot_json TEXT;
    ALTER TABLE automation_fires ADD COLUMN outcome TEXT;
    ALTER TABLE automation_fires ADD COLUMN reason_detail TEXT;
    ALTER TABLE automation_fires ADD COLUMN waiting_since TEXT;
    CREATE UNIQUE INDEX idx_automation_fires_request ON automation_fires(start_request_id) WHERE start_request_id IS NOT NULL;
    CREATE UNIQUE INDEX idx_automation_fires_number ON automation_fires(automation_id, number);

    -- A fire with no run yet must not start once its thread was put away, also when the thread is restored at once.
    CREATE TRIGGER automation_fires_cancelled_with_thread AFTER UPDATE OF archived_at ON tasks
    WHEN NEW.archived_at IS NOT NULL
    BEGIN
      UPDATE automation_fires SET state = 'cancelled', cancel_requested = 1, reason = 'thread_archived', reason_detail = NULL, ended_at = datetime('now')
      WHERE state = 'reserved'
        AND (child_thread_id = NEW.id OR automation_id IN (SELECT id FROM automations WHERE thread_id = NEW.id))
        AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.start_request_id = automation_fires.start_request_id);
    END;
  `);
}
