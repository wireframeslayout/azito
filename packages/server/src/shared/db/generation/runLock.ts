import path from 'path';
import type { SecretFileGuard } from '../../os/secretFileGuard';
import { DatabaseInUseError, type HeldDatabase, type LockHolder } from './lockHolder';
import { ensurePrivateFile } from './privateFile';

/** One file per data directory, whatever the generation: whoever holds it is the hub (or a command that changes the database). */
const LOCK_FILE = 'hub-run.lock';

export class HubAlreadyRunningError extends Error {
  constructor(readonly file: string) {
    super(`An AZITO hub (or \`azito db\` / \`azito rollback\`) is already running on this data: ${file} is held. Stop it first`);
    this.name = 'HubAlreadyRunningError';
  }
}

/**
 * Takes the run lock and keeps it until `close()` or the end of this process. It is an SQLite file held exclusively by the
 * lock holder process: the OS releases it however that ends, on every OS, so there is no stale lock to judge.
 */
export async function acquireRunLock(holder: LockHolder, dbPath: string, guard: SecretFileGuard, waitMs: number): Promise<HeldDatabase> {
  const file = path.join(path.dirname(dbPath), LOCK_FILE);
  ensurePrivateFile(file, guard);
  try {
    return await holder.hold(file, waitMs, { create: true });
  } catch (err) {
    if (err instanceof DatabaseInUseError) throw new HubAlreadyRunningError(file);
    throw err;
  }
}
