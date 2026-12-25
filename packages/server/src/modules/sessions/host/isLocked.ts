import fs from 'fs';
import { DatabaseSync } from 'node:sqlite';

/** SQLITE_BUSY, the low byte of the extended codes. */
const BUSY = 5;

/**
 * Whether a runner holds the conversation's lock (see `runner/conversationLock.ts`): asked by trying to take it. Node's
 * own SQLite, so that this runs where there are no native modules (an agent server).
 */
export function isLocked(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const db = new DatabaseSync(file);
  try {
    // No waiting: the default busy timeout is zero.
    db.exec('BEGIN EXCLUSIVE');
    db.exec('ROLLBACK');
    return false;
  } catch (err) {
    const { errcode } = err as { errcode?: number };
    if (errcode === undefined || (errcode & 0xff) !== BUSY) throw err;
    return true;
  } finally {
    db.close();
  }
}
