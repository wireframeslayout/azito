import type Database from 'better-sqlite3';

export const version = 137;
export const description = 'Automations: what a person was shown when they turned it on, and which approval a fire is of';

export function up(db: Database.Database): void {
  db.exec(`
    ALTER TABLE automations ADD COLUMN approved_view_json TEXT;
    ALTER TABLE automations ADD COLUMN approved_at TEXT;
    ALTER TABLE automations ADD COLUMN approval_no INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE automations ADD COLUMN off_no INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE automation_fires ADD COLUMN approval_no INTEGER;
  `);
}
