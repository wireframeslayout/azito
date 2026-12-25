import fs from 'fs';

/** SQLITE_BUSY, the low byte of the extended codes. */
const BUSY = 5;

/**
 * Loaded at the first look, not with the module: Node 24 announces `node:sqlite` as experimental when it is loaded, and
 * that would be in the output of every command of the bundled hub. Only that one warning is kept back.
 */
function nodeSqlite(): typeof import('node:sqlite') {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: never[]) => {
    if (String(warning).startsWith('SQLite is an experimental feature')) return;
    Reflect.apply(emit, process, [warning, ...rest]);
  }) as typeof process.emitWarning;
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
}

/**
 * Whether a runner holds the conversation's lock (see `runner/conversationLock.ts`): asked by trying to take it. Node's
 * own SQLite, so that this runs where there are no native modules (an agent server).
 */
export function isLocked(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const { DatabaseSync } = nodeSqlite();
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
