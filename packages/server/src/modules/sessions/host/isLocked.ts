import fs from 'fs';
import Database from 'better-sqlite3';

/** Whether a runner holds the conversation's lock (see `runner/conversationLock.ts`): asked by trying to take it. */
export function isLocked(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const db = new Database(file, { fileMustExist: true, timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
    db.exec('ROLLBACK');
    return false;
  } catch (err) {
    if (!(err as { code?: string }).code?.startsWith('SQLITE_BUSY')) throw err;
    return true;
  } finally {
    db.close();
  }
}
