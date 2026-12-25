import Database from 'better-sqlite3';
import type { SqliteDatabase } from '../Database';

/** Another process has the file open (an older hub, typically), so it cannot be held. */
export class DatabaseInUseError extends Error {
  constructor(readonly file: string) {
    super(`${file} is in use by another process`);
    this.name = 'DatabaseInUseError';
  }
}

/** A database held so that no other process can read or write it, until `close()` or the end of this process. */
export interface HeldDatabase {
  readonly file: string;
  readonly db: SqliteDatabase;
  close(): void;
}

/**
 * Every connection that holds a lock, referenced for as long as it holds it: better-sqlite3 closes a connection that is
 * garbage-collected, and the hub keeps no other reference to these once it has started.
 */
const holding = new Set<SqliteDatabase>();

/**
 * Takes the exclusive lock of an SQLite file and keeps it (`locking_mode = EXCLUSIVE`): another process's first read fails
 * with SQLITE_BUSY, and the OS releases the lock when this process ends however it ends. Nothing is written to the content.
 * Do not open and close the file with `fs` while it is held: on POSIX that drops the process's locks on it.
 */
export function holdDatabase(file: string, waitMs: number, options: { create?: boolean } = {}): HeldDatabase {
  const db = new Database(file, { fileMustExist: options.create !== true, timeout: waitMs });
  try {
    db.pragma('locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE');
    db.exec('COMMIT');
  } catch (err) {
    db.close();
    if ((err as { code?: string }).code?.startsWith('SQLITE_BUSY')) throw new DatabaseInUseError(file);
    throw err;
  }
  holding.add(db);
  return {
    file,
    db,
    close: () => {
      holding.delete(db);
      db.close();
    },
  };
}
