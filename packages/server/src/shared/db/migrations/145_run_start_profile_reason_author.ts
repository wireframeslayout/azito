import type Database from 'better-sqlite3';

export const version = 145;
export const description = 'runs.default_profile: the profile a workflow run was started with; run_steps.reason_parts: the reason with the hub\'s words and an agent\'s kept apart';

/** NULL in both: not known, as for all that was written before. */
export function up(db: Database.Database): void {
  db.exec('ALTER TABLE runs ADD COLUMN default_profile TEXT');
  db.exec('ALTER TABLE run_steps ADD COLUMN reason_parts TEXT');
}
