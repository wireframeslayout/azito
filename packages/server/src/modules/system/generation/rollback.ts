import type { RollbackState } from './rollbackState';

/** What a rollback does to this machine; the CLI wires the real ones. */
export interface RollbackHost {
  currentVersion(): string;
  /** The versions whose folders are there. */
  installedVersions(): string[];
  /** Whether both versions use the same database, so that the earlier one shows everything written since. */
  usesSameDatabase(a: string, b: string): boolean;
  /** Additional read-only explanation after the switch. Unknown or unavailable facts may be omitted. */
  completionNote?(from: string, to: string): string;
  /** Whether the version's folder is there to go back to. */
  isInstalled(version: string): boolean;
  /** Why the database `version` uses cannot be gone back to, or null. `read`: the hub is stopped, so it can be opened. */
  databaseProblem(version: string, read: boolean): string | null;
  /**
   * Runs and unanswered questions that would be cut off, one line each, from what actually runs. What cannot be checked is
   * a line too: it is never taken as stopped.
   */
  activeWork(): Promise<string[]>;
  /** Ends what is still there but idle (the headless conversations' runners), once nothing works; throws when one stays. */
  stopRunners(): Promise<void>;
  readState(): RollbackState | null;
  writeState(state: RollbackState): void;
  clearState(): void;
  stopHub(): Promise<void>;
  /** False where there is nothing to start it with (no service installed): the person starts it. */
  startHub(): Promise<boolean>;
  /** Takes the hub's run lock, which proves no hub is running; returns the release. */
  confirmStopped(): Promise<() => Promise<void>>;
  switchTo(version: string): Promise<void>;
  log(message: string): void;
}

function refusal(active: string[]): Error {
  return new Error(`Nothing was changed: finish or stop these first.\n${active.map((line) => `  ${line}`).join('\n')}`);
}

/** The hub is stopped here: anything wrong starts it again as it was. */
async function stopAndCheck(host: RollbackHost, toVersion: string): Promise<() => Promise<void>> {
  await host.stopHub();
  const release = await host.confirmStopped();
  // Work may have begun between the first look and the stop.
  const failure = await whatForbidsSwitching(host, toVersion);
  if (failure === null) return release;
  await release();
  host.clearState();
  await host.startHub();
  throw failure;
}

async function whatForbidsSwitching(host: RollbackHost, toVersion: string): Promise<Error | null> {
  const active = await host.activeWork();
  if (active.length > 0) return refusal(active);
  const problem = host.databaseProblem(toVersion, true);
  if (problem !== null) return new Error(`Nothing was changed: ${problem}`);
  return host.stopRunners().then(() => null, (err: unknown) => new Error(`Nothing was changed: ${(err as Error).message}`));
}

function unknownVersion(others: string[]): Error {
  const choose = others.length === 0
    ? 'No other version is installed here.'
    : `Choose one of the installed versions and run \`azito rollback --to <version> --yes\`: ${others.join(', ')}`;
  return new Error(`Nothing was changed: which version to go back to is not known. ${choose}`);
}

/**
 * The rollback that was cut off and is to be finished, or null. A record counts only while one of its two versions is in
 * use: with any other, something has been installed since, and going on would put an old version back.
 */
export function unfinishedRollback(host: Pick<RollbackHost, 'readState' | 'currentVersion'>): RollbackState | null {
  const earlier = host.readState();
  if (!earlier) return null;
  const current = host.currentVersion();
  if (current === earlier.toVersion) return earlier;
  // Switched once and switched back since (a new upgrade): that rollback is over.
  return current === earlier.fromVersion && earlier.step !== 'starting' ? earlier : null;
}

function begin(host: RollbackHost, toVersion: string | undefined): RollbackState {
  const earlier = unfinishedRollback(host);
  if (earlier) {
    if (toVersion !== undefined && toVersion !== earlier.toVersion) {
      throw new Error(`A rollback to ${earlier.toVersion} did not finish. Run \`azito rollback --yes\` without a version to finish it first`);
    }
    return earlier;
  }
  host.clearState();
  const fromVersion = host.currentVersion();
  if (toVersion === undefined) throw unknownVersion(host.installedVersions().filter((version) => version !== fromVersion));
  if (toVersion === fromVersion) throw new Error(`${toVersion} is the version in use`);
  if (!host.isInstalled(toVersion)) throw new Error(`${toVersion} is not installed here, so it cannot be gone back to`);
  return { fromVersion, toVersion, step: 'checking' };
}

/** Everything that happens before the version is switched; each step is recorded first. */
async function leaveCurrentVersion(host: RollbackHost, state: RollbackState, at: (step: RollbackState['step']) => void): Promise<void> {
  const problem = host.databaseProblem(state.toVersion, false);
  if (problem !== null) {
    host.clearState();
    throw new Error(`Nothing was changed: ${problem}`);
  }
  at('checking');
  const active = await host.activeWork();
  if (active.length > 0) {
    host.clearState();
    // A run that was cut off after stopping the hub: it is started again as it was.
    if (state.step !== 'checking') await host.startHub();
    throw refusal(active);
  }
  at('stopping');
  const release = await stopAndCheck(host, state.toVersion);
  try {
    at('switching');
    await host.switchTo(state.toVersion);
  } finally {
    await release();
  }
}

/**
 * Goes back to an earlier version: close new runs, refuse while work is active, stop the hub and see that it stopped, switch
 * the version, start it. A run that was cut off goes on from the record.
 */
export async function runRollback(host: RollbackHost, toVersion: string | undefined): Promise<void> {
  const state = begin(host, toVersion);
  const at = (step: RollbackState['step']): void => {
    host.writeState({ ...state, step });
    host.log(`rollback ${state.fromVersion} -> ${state.toVersion}: ${step}`);
  };
  if (host.currentVersion() !== state.toVersion) await leaveCurrentVersion(host, state, at);
  at('starting');
  // Read the original generation before the older version can start and change delivery state.
  let note = '';
  try {
    const explained = host.completionNote?.(state.fromVersion, state.toVersion);
    note = explained !== undefined
      ? ` ${explained}`
      : (host.usesSameDatabase(state.fromVersion, state.toVersion)
        ? ''
        : ` What was written after the upgrade stays in ${state.fromVersion}'s database and is not shown by ${state.toVersion}.`);
  } catch {
    // A version marker may be unreadable after the switch; that must not turn a completed rollback into a failure.
  }
  const asked = await host.startHub();
  host.clearState();
  // Where nothing could be asked, how to start it has just been said.
  host.log(`Switched to ${state.toVersion}${asked ? ' and asked it to start (check with `azito status`)' : ''}.${note}`);
}
