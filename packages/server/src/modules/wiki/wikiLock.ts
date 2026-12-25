// One writer of a wiki folder across processes: an exclusive SQLite lock on a file in it, which the OS releases when its
// holder dies. Not `shared/processLock`: on Linux and macOS its socket file stays behind after a crash.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { ownPath } from './wikiPaths';
import { WikiError } from './wikiTypes';

export const LOCK_FILE = '.lock.db';

export async function withWikiLock<T>(root: string, work: () => Promise<T>): Promise<T> {
  fs.mkdirSync(root, { recursive: true });
  const lock = new Database(path.join(ownPath(root, ''), LOCK_FILE), { timeout: 0 });
  try {
    try {
      lock.pragma('locking_mode = EXCLUSIVE');
      lock.exec('BEGIN EXCLUSIVE');
    } catch (err) {
      if (!(err as { code?: string }).code?.startsWith('SQLITE_BUSY')) throw err;
      throw new WikiError(409, 'wiki_busy', 'Another process is writing the wiki. Try again when it has finished.');
    }
    return await work();
  } finally {
    lock.close();
  }
}
