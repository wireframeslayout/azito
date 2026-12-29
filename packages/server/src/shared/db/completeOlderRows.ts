import type Database from 'better-sqlite3';
import { takeWindowNumber } from './windowNumber';

/**
 * Completes the chats an older version of the same generation wrote after this one's migrations were applied: it does not
 * know the columns and tables they added, and a migration runs only once. Runs each time the database is opened, before
 * anything reads a chat.
 */
export function completeOlderRows(db: Database.Database): void {
  db.transaction(() => {
    // Migration 100: a chat without a number cannot be read at all.
    const assign = db.prepare('UPDATE sessions SET number = ? WHERE id = ?');
    for (const { id } of db.prepare('SELECT id FROM sessions WHERE number IS NULL ORDER BY id').all() as { id: number }[]) assign.run(takeWindowNumber(db), id);
    // Migration 112: only the window a chat is still in is known; those it left meanwhile are not.
    db.prepare('INSERT OR IGNORE INTO session_windows (session_id, window_id) SELECT id, window_id FROM sessions WHERE window_id IS NOT NULL').run();
  }).immediate();
}
