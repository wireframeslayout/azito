import type Database from 'better-sqlite3';

export const version = 131;
export const description = 'runs: the request that started a workflow run, so that sending it again starts no second';

export function up(db: Database.Database): void {
  db.exec(`
    ALTER TABLE runs ADD COLUMN start_request_id TEXT;
    ALTER TABLE runs ADD COLUMN start_request_hash TEXT;
    CREATE UNIQUE INDEX idx_runs_start_request ON runs(start_request_id) WHERE start_request_id IS NOT NULL;
  `);
}
