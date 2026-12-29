import type Database from 'better-sqlite3';

export const version = 108;
export const description = 'Per-server limit of chats running at once (NULL = unlimited)';

export function up(db: Database.Database): void {
  // The default 8 fills existing rows as well; NULL means unlimited.
  db.exec('ALTER TABLE servers ADD COLUMN max_chats INTEGER DEFAULT 8');
}
