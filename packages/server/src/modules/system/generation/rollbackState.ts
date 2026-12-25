import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';

const schema = z.object({ fromVersion: z.string(), toVersion: z.string(), step: z.enum(['checking', 'stopping', 'switching', 'starting']) });
/** How far `azito rollback` got. While the file is there, no new run is started. */
export type RollbackState = z.infer<typeof schema>;

export function rollbackStatePath(dataDir: string): string {
  return path.join(dataDir, 'rollback-state.json');
}

export function readRollbackState(dataDir: string): RollbackState | null {
  const file = rollbackStatePath(dataDir);
  if (!fs.existsSync(file)) return null;
  return schema.parse(JSON.parse(fs.readFileSync(file, 'utf-8')));
}

/**
 * Whether a rollback away from the running version is unfinished. A record of another version's rollback, or one whose
 * version is already switched ('starting'), is over: this version running again was put back on purpose.
 */
export function isRollbackInProgress(dataDir: string, runningVersion: string | null): boolean {
  const state = readRollbackState(dataDir);
  return state !== null && state.step !== 'starting' && state.fromVersion === runningVersion;
}

/** The part of a rollback during which even a person's typing is refused: from stopping the hub until the version is switched. */
export function isRollbackStoppingHub(dataDir: string, runningVersion: string | null): boolean {
  const state = readRollbackState(dataDir);
  return (state?.step === 'stopping' || state?.step === 'switching') && state.fromVersion === runningVersion;
}

/** Replaces the record in one rename: a process that ends while writing leaves the previous record, never half of one. */
export function writeRollbackState(dataDir: string, state: RollbackState, guard: SecretFileGuard): void {
  const file = rollbackStatePath(dataDir);
  const tmp = `${file}.tmp`;
  guard.writeSecretFile(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

export function clearRollbackState(dataDir: string): void {
  fs.rmSync(rollbackStatePath(dataDir), { force: true });
}
