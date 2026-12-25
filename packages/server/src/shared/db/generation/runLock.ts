import path from 'path';
import type { SecretFileGuard } from '../../os/secretFileGuard';
import { DatabaseInUseError, holdDatabase, type HeldDatabase } from './holdDatabase';

/** One file per data directory, whatever the generation: whoever holds it is the hub (or a command that changes the database). */
const LOCK_FILE = 'hub-run.lock';

export class HubAlreadyRunningError extends Error {
  constructor(readonly file: string) {
    super(`An AZITO hub (or \`azito db\` / \`azito rollback\`) is already running on this data: ${file} is held. Stop it first`);
    this.name = 'HubAlreadyRunningError';
  }
}

/**
 * Takes the run lock and keeps it until `close()` or the end of the process. It is an SQLite file held exclusively: the OS
 * releases it however the holder ends, on every OS, so there is no stale lock to judge.
 */
export function acquireRunLock(dbPath: string, guard: SecretFileGuard, waitMs: number): HeldDatabase {
  const file = path.join(path.dirname(dbPath), LOCK_FILE);
  guard.prepareFile(file);
  try {
    return holdDatabase(file, waitMs, { create: true });
  } catch (err) {
    if (err instanceof DatabaseInUseError) throw new HubAlreadyRunningError(file);
    throw err;
  }
}
