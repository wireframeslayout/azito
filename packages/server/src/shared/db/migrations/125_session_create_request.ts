import type Database from 'better-sqlite3';

export const version = 125;
export const description = 'The request that made a conversation, so that the same one sent again makes no second';

export function up(db: Database.Database): void {
  // What was asked for is kept beside the sender's ID: the same ID for something else is refused.
  db.exec('ALTER TABLE sessions ADD COLUMN create_request_id TEXT');
  db.exec('ALTER TABLE sessions ADD COLUMN create_request TEXT');
  db.exec('CREATE UNIQUE INDEX idx_sessions_create_request ON sessions(create_request_id) WHERE create_request_id IS NOT NULL');
}
