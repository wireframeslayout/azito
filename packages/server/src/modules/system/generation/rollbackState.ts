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

/** Once the version is switched ('starting'), a hub of this version that runs again was put back on purpose. */
export function isRollbackInProgress(dataDir: string): boolean {
  const state = readRollbackState(dataDir);
  return state !== null && state.step !== 'starting';
}

export function writeRollbackState(dataDir: string, state: RollbackState, guard: SecretFileGuard): void {
  guard.writeSecretFile(rollbackStatePath(dataDir), JSON.stringify(state));
}

export function clearRollbackState(dataDir: string): void {
  fs.rmSync(rollbackStatePath(dataDir), { force: true });
}
