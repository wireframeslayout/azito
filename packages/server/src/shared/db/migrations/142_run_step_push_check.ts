import type Database from 'better-sqlite3';

export const version = 142;
export const description = 'run_steps.push_check / push_told: where the hub\'s check of a push step stands, and whether the agent was told what is missing';

export function up(db: Database.Database): void {
  db.exec(`ALTER TABLE run_steps ADD COLUMN push_check TEXT
    CHECK (push_check IN ('checking', 'verified', 'pr_not_checked', 'accepted_unchecked'))`);
  db.exec('ALTER TABLE run_steps ADD COLUMN push_told INTEGER NOT NULL DEFAULT 0');
}
