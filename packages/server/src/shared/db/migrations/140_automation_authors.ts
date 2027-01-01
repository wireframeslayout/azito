import type Database from 'better-sqlite3';

export const version = 140;
export const description = 'Automations: fires started without approval or run again, and allowed authors told by number';

export function up(db: Database.Database): void {
  db.exec(`
    -- The service's number of the author a fire starts without approval for; null where a person approves.
    ALTER TABLE automation_fires ADD COLUMN unattended_author_id INTEGER;
    ALTER TABLE automation_fires ADD COLUMN rerun_of INTEGER;
    -- Set by a rerun that marked its issue as dealt with.
    ALTER TABLE automation_fires ADD COLUMN took_key INTEGER NOT NULL DEFAULT 0;

    -- A rerun that ends with no run made gives back what it took, so that the watch comes to the issue again.
    CREATE TRIGGER automation_rerun_given_back AFTER UPDATE OF state ON automation_fires
    WHEN NEW.took_key = 1 AND NEW.run_id IS NULL AND NEW.state IN ('failed', 'skipped', 'cancelled')
      AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.start_request_id = NEW.start_request_id)
    BEGIN
      DELETE FROM automation_seen WHERE automation_id = NEW.automation_id AND source_key = NEW.source_key;
    END;

    -- A fire a person tried may be of an issue too: it neither goes off with the automation nor gives the issue back.
    DROP TRIGGER automation_issue_fires_off;
    CREATE TRIGGER automation_issue_fires_off AFTER UPDATE OF enabled ON automations
    WHEN NEW.enabled = 0
    BEGIN
      UPDATE automation_fires SET state = 'cancelled', cancel_requested = 1, reason = 'automation_off', reason_detail = NULL,
        waiting_since = NULL, ended_at = datetime('now')
      WHERE automation_id = NEW.id AND kind = 'due' AND source_key LIKE 'issue:%' AND state IN ('waiting_approval', 'reserved')
        AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.start_request_id = automation_fires.start_request_id);
    END;

    DROP TRIGGER automation_issue_given_back;
    CREATE TRIGGER automation_issue_given_back AFTER UPDATE OF state ON automation_fires
    WHEN NEW.kind = 'due' AND NEW.source_key LIKE 'issue:%' AND NEW.run_id IS NULL
      AND (NEW.state = 'failed'
        OR (NEW.state = 'skipped' AND NEW.reason = 'settings_changed')
        OR (NEW.state = 'cancelled' AND NEW.reason IN ('automation_off', 'settings_changed', 'thread_archived')))
      AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.start_request_id = NEW.start_request_id)
    BEGIN
      DELETE FROM automation_seen WHERE automation_id = NEW.automation_id AND source_key = NEW.source_key;
    END;

    -- Names alone were never acted on: no automation with any could be turned on.
    UPDATE automations SET target_json = json_set(target_json, '$.allowedAuthors', json('[]'))
    WHERE json_extract(target_json, '$.kind') = 'issues' AND json_type(target_json, '$.allowedAuthors[0]') = 'text';
  `);
}
