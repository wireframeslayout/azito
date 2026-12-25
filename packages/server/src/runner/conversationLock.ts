import { DatabaseSync } from 'node:sqlite';

// One runner per conversation: an exclusive SQLite lock on a file of the conversation's folder, which the OS releases
// however its holder ends (a socket or a pid file is left behind by a crash). Node's own SQLite, so the runner stays one
// file without native modules. The hub asks whether it is held (`modules/sessions/host/isLocked.ts`).

/** SQLITE_BUSY. */
const BUSY = 5;
const RETRY_MS = 100;

/** Holds the lock until this process ends. Rejects when another process still has it after `waitMs`. */
export async function holdConversationLock(file: string, waitMs: number): Promise<DatabaseSync> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA locking_mode = EXCLUSIVE');
      db.exec('BEGIN EXCLUSIVE');
      return db;
    } catch (err) {
      db.close();
      if ((err as { errcode?: number }).errcode !== BUSY) throw err;
      if (Date.now() >= deadline) throw new Error('Another runner holds this conversation: claude was not started');
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}
