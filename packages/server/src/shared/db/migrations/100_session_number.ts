import type Database from 'better-sqlite3';
import { takeWindowNumber } from '../windowNumber';

export const version = 100;
export const description = 'A chat has a W-number shared with windows';

export function up(db: Database.Database): void {
  // The number shown as W-n, from the same sequence windows' AUTOINCREMENT id uses. It is never changed or reused.
  db.exec('ALTER TABLE sessions ADD COLUMN number INTEGER');
  db.exec('CREATE UNIQUE INDEX idx_sessions_number ON sessions(number) WHERE number IS NOT NULL');
  const rows = db.prepare('SELECT id FROM sessions ORDER BY id').all() as { id: number }[];
  const assign = db.prepare('UPDATE sessions SET number = ? WHERE id = ?');
  for (const row of rows) {
    assign.run(takeWindowNumber(db), row.id);
  }
}
