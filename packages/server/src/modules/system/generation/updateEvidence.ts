import fs from 'fs';
import path from 'path';
import type { DataPaths } from '../../../shared/dataDir';
import { runCommandSpec, runHostOf } from '../../../shared/exec/runCommandSpec';
import type { HostEnv } from '../../../shared/os/hostEnv';
import { listProcessesWith } from '../../../shared/os/processList';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
import type { GenerationRecord, UpdateRunRef } from '../../../shared/db/generation/record';
import { resolveHubInstallPaths } from '../hubInstall';
import { readHubPointer } from '../hubPointer';
import { UpdateStateManager, type UpdateState } from '../UpdateStateManager';

/** What can be seen on this machine about the in-app update and which version is the one in use. */
export interface UpdateEvidence {
  updateState(): UpdateState | null;
  /** Whether an `update-run` process of this data directory exists; null when the processes cannot be listed. */
  updaterRunning(): Promise<boolean | null>;
  /** The version `current` / `current.txt` names; null when there is none (a source checkout) or it cannot be read. */
  pointedVersion(): string | null;
}

export interface UpdateEvidenceHost {
  dataPaths: DataPaths;
  hostEnv: HostEnv;
  secretFileGuard: SecretFileGuard;
  bundleRoot: string | null;
}

function readPointedVersion(host: UpdateEvidenceHost): string | null {
  if (host.bundleRoot === null) return null;
  try {
    const { hubDir } = resolveHubInstallPaths({ platform: host.hostEnv.platform, bundleRoot: host.bundleRoot });
    if (host.hostEnv.platform === 'win32') return readHubPointer(path.join(hubDir, 'current.txt'));
    return path.basename(fs.readlinkSync(path.join(hubDir, 'current')));
  } catch (err) {
    console.warn(`[db] Cannot tell which version is in use: ${(err as Error).message}`);
    return null;
  }
}

export function createUpdateEvidence(host: UpdateEvidenceHost): UpdateEvidence {
  const states = new UpdateStateManager(host.dataPaths.updateState, host.dataPaths.updateLog, host.secretFileGuard);
  const fold = (text: string): string => (host.hostEnv.platform === 'win32' ? text.toLowerCase() : text);
  return {
    updateState: () => states.read(),
    async updaterRunning() {
      try {
        const processes = await listProcessesWith(host.hostEnv.platform, (spec) => runCommandSpec(spec, runHostOf(host.hostEnv)));
        const dataDir = fold(host.dataPaths.dir);
        return processes.some((p) => p.commandLine.includes('update-run') && fold(p.commandLine).includes(dataDir));
      } catch (err) {
        console.warn(`[db] Cannot list processes: ${(err as Error).message}`);
        return null;
      }
    },
    pointedVersion: () => readPointedVersion(host),
  };
}

/** The update that is bringing this version in right now, to be recorded so that its success can confirm the upgrade later. */
export function incomingUpdate(state: UpdateState | null, appVersion: string | null): UpdateRunRef | null {
  if (state?.status !== 'running' || state.toVersion !== appVersion) return null;
  return { fromVersion: state.fromVersion, toVersion: state.toVersion, startedAt: state.startedAt };
}

/**
 * The upgrade is confirmed by the in-app update only when all three hold: the recorded run succeeded, its `update-run`
 * process has ended (it can still roll back after writing success), and `current` names this version. Anything that cannot
 * be checked leaves it to the operator.
 */
export async function confirmedByUpdate(record: GenerationRecord, appVersion: string | null, evidence: UpdateEvidence): Promise<boolean> {
  const run = record.updateRun;
  const state = evidence.updateState();
  if (!run || !state || state.status !== 'success' || run.toVersion !== appVersion) return false;
  if (state.fromVersion !== run.fromVersion || state.toVersion !== run.toVersion || state.startedAt !== run.startedAt) return false;
  if ((await evidence.updaterRunning()) !== false) return false;
  return evidence.pointedVersion() === appVersion;
}

/** Why the operator cannot confirm yet, or null. An update still working could put the old version back. */
export async function operatorConfirmRefusal(evidence: UpdateEvidence): Promise<string | null> {
  const running = await evidence.updaterRunning();
  if (running === false) return null;
  // Not being able to look is not the same as "it has ended": the updater can still roll back after writing success.
  return running ? 'An update is still in progress. Confirm after it has finished' : 'Could not check whether an update is still in progress (the processes cannot be listed). Nothing was changed';
}
