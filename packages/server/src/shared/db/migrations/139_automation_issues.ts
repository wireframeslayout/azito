import type Database from 'better-sqlite3';

export const version = 139;
export const description = 'Automations over issues: what was read of the issues, the approval of each fire, and what gives an issue back';

export function up(db: Database.Database): void {
  db.exec(`
    ALTER TABLE automations ADD COLUMN baseline_target TEXT;
    ALTER TABLE automations ADD COLUMN read_failures INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE automations ADD COLUMN read_retry_at TEXT;
    ALTER TABLE automation_fires ADD COLUMN rev INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE automation_fires ADD COLUMN answer_id TEXT;

    -- A thread put away also gives way a turning on that is still being looked at.
    DROP TRIGGER automations_off_with_thread;
    CREATE TRIGGER automations_off_with_thread AFTER UPDATE OF archived_at ON tasks
    WHEN NEW.archived_at IS NOT NULL
    BEGIN
      UPDATE automations SET enabled = 0, approved_fingerprint = NULL, next_at = NULL, off_no = off_no + 1 WHERE thread_id = NEW.id;
    END;

    -- However an automation goes off, no fire of an issue that has no run waits on or starts.
    CREATE TRIGGER automation_issue_fires_off AFTER UPDATE OF enabled ON automations
    WHEN NEW.enabled = 0
    BEGIN
      UPDATE automation_fires SET state = 'cancelled', cancel_requested = 1, reason = 'automation_off', reason_detail = NULL,
        waiting_since = NULL, ended_at = datetime('now')
      WHERE automation_id = NEW.id AND source_key LIKE 'issue:%' AND state IN ('waiting_approval', 'reserved')
        AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.start_request_id = automation_fires.start_request_id);
    END;

    -- An issue no run was ever made of, taken from its fire by something other than a person's "no" or the issue itself,
    -- is not dealt with: its key is given back in the same transaction.
    CREATE TRIGGER automation_issue_given_back AFTER UPDATE OF state ON automation_fires
    WHEN NEW.source_key LIKE 'issue:%' AND NEW.run_id IS NULL
      AND (NEW.state = 'failed'
        OR (NEW.state = 'skipped' AND NEW.reason = 'settings_changed')
        OR (NEW.state = 'cancelled' AND NEW.reason IN ('automation_off', 'settings_changed', 'thread_archived')))
      AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.start_request_id = NEW.start_request_id)
    BEGIN
      DELETE FROM automation_seen WHERE automation_id = NEW.automation_id AND source_key = NEW.source_key;
    END;
  `);
}
