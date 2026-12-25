import type { RollbackState } from './rollbackState';

/** What a rollback does to this machine; the CLI wires the real ones. */
export interface RollbackHost {
  currentVersion(): string;
  /** Whether the version's folder is there to go back to. */
  isInstalled(version: string): boolean;
  /** Runs and unanswered questions that would be cut off, one line each. */
  activeWork(): string[];
  readState(): RollbackState | null;
  writeState(state: RollbackState): void;
  clearState(): void;
  stopHub(): Promise<void>;
  startHub(): Promise<void>;
  /** Takes the hub's run lock, which proves no hub is running; returns the release. */
  confirmStopped(): () => void;
  switchTo(version: string): Promise<void>;
  log(message: string): void;
}

function refusal(active: string[]): Error {
  return new Error(`Nothing was changed: finish or stop these first.\n${active.map((line) => `  ${line}`).join('\n')}`);
}

async function stopAndCheck(host: RollbackHost): Promise<() => void> {
  await host.stopHub();
  const release = host.confirmStopped();
  // One may have started between the first look and the stop.
  const active = host.activeWork();
  if (active.length === 0) return release;
  release();
  host.clearState();
  await host.startHub();
  throw refusal(active);
}

function begin(host: RollbackHost, toVersion: string | undefined): RollbackState {
  const earlier = host.readState();
  // Switched once and switched back since (a new upgrade): that rollback is over.
  if (earlier && !(earlier.step === 'starting' && host.currentVersion() === earlier.fromVersion)) {
    if (toVersion !== undefined && toVersion !== earlier.toVersion) {
      throw new Error(`A rollback to ${earlier.toVersion} did not finish. Run \`azito rollback\` without a version to finish it first`);
    }
    return earlier;
  }
  if (toVersion === undefined) throw new Error('Which version to go back to is not known: name it, for example `azito rollback --to v0.13.0`');
  const fromVersion = host.currentVersion();
  if (toVersion === fromVersion) throw new Error(`${toVersion} is the version in use`);
  if (!host.isInstalled(toVersion)) throw new Error(`${toVersion} is not installed here, so it cannot be gone back to`);
  return { fromVersion, toVersion, step: 'checking' };
}

/**
 * Goes back to an earlier version: close new runs, refuse while work is active, stop the hub and see that it stopped, switch
 * the version, start it. Each step is recorded first, so a run that was cut off goes on from there.
 */
export async function runRollback(host: RollbackHost, toVersion: string | undefined): Promise<void> {
  const state = begin(host, toVersion);
  const at = (step: RollbackState['step']): void => {
    host.writeState({ ...state, step });
    host.log(`rollback ${state.fromVersion} -> ${state.toVersion}: ${step}`);
  };
  if (host.currentVersion() !== state.toVersion) {
    at('checking');
    const active = host.activeWork();
    if (active.length > 0) {
      host.clearState();
      throw refusal(active);
    }
    at('stopping');
    const release = await stopAndCheck(host);
    try {
      at('switching');
      await host.switchTo(state.toVersion);
    } finally {
      release();
    }
  }
  at('starting');
  await host.startHub();
  host.clearState();
  host.log(`Now running ${state.toVersion}. What was written after the upgrade stays in this version's database and is not shown by ${state.toVersion}.`);
}
