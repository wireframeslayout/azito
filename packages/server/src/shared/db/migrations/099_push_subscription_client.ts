import type Database from 'better-sqlite3';

export const version = 99;
export const description = 'Bind a push subscription to the client (device) that registered it';

export function up(db: Database.Database): void {
  // NULL: registered with the UI token (or before this column), which no revocation removes.
  db.exec('ALTER TABLE push_subscriptions ADD COLUMN client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE');
}
