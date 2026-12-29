import fs from 'fs';
import type { SecretFileGuard } from '../../shared/os/secretFileGuard';

export type UpdateStep = 'download' | 'verify' | 'extract' | 'smoke-test' | 'switch' | 'restart' | 'health-check';
export type UpdateRunStatus = 'running' | 'success' | 'failed';

export interface UpdateStepEntry {
  step: UpdateStep;
  status: 'running' | 'ok' | 'error';
  message: string;
}

export interface UpdateState {
  status: UpdateRunStatus;
  step: UpdateStep;
  fromVersion: string;
  toVersion: string;
  startedAt: string;
  completedAt?: string;
  error?: string;
  /** Something worth knowing about a run that did not fail (a stop that arrived after the update had completed). */
  note?: string;
  steps: UpdateStepEntry[];
}

const LOG_TAIL_DEFAULT = 200;

/**
 * The longest an `update-run` can be between switching the pointer and writing that it succeeded: the service restart (each
 * of its commands is cut at 60 s; on Windows also the hub's 20 s to end and the sweeps of its processes), the health wait
 * (30 s, 90 s on Windows), and on Windows the tidying of the old versions (60 s for each look, 5 min for each folder removed).
 * 15 min covers that with room. A run that somehow takes longer is answered "not known", never with a wrong version.
 */
const MAX_SWITCH_TO_SUCCESS_MS = 15 * 60_000;

/**
 * Persists the in-progress/last-run update state and log across hub restarts
 * (the update itself restarts the hub process, so this state must live on
 * disk rather than in memory). One state file per hub install — a new
 * `startUpdate()` call is refused while a previous run's state is still
 * present with status "running" (see SystemUpdateService).
 */
export class UpdateStateManager {
  constructor(private statePath: string, private logPath: string, private guard: SecretFileGuard) {}

  read(): UpdateState | null {
    try {
      const content = fs.readFileSync(this.statePath, 'utf-8');
      return JSON.parse(content) as UpdateState;
    } catch {
      return null;
    }
  }

  write(state: UpdateState): void {
    this.guard.writeSecretFile(this.statePath, JSON.stringify(state, null, 2));
  }

  clear(): void {
    try {
      fs.unlinkSync(this.statePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  appendLog(line: string): void {
    const timestamp = new Date().toISOString();
    this.guard.appendSecretFile(this.logPath, `[${timestamp}] ${line}\n`);
  }

  /**
   * The version the in-app update that last succeeded came from, when `current` is still where it left the hub: it went to
   * `current`, and the pointer was last written by that run (`switchedAtMs`: a rollback, a switch by hand or a reinstall
   * writes it too). A later write is not the run's, and neither is one longer before the success than a run can take: the
   * clock has been set back since. Null when that cannot be told. The log is read, not the state: the state is cleared once it has been shown.
   */
  previousVersionOf(current: string, switchedAtMs: number): string | null {
    let content: string;
    try {
      content = fs.readFileSync(this.logPath, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    const last = content.split('\n').map((line) => SUCCESS_LINE.exec(line.trimEnd())).filter((match) => match !== null).at(-1);
    if (!last) return null;
    const [, at, fromVersion, toVersion] = last;
    const took = Date.parse(at) - switchedAtMs;
    return toVersion === current && took >= 0 && took <= MAX_SWITCH_TO_SUCCESS_MS ? fromVersion : null;
  }

  readLog(tailLines: number = LOG_TAIL_DEFAULT): string[] {
    let content: string;
    try {
      content = fs.readFileSync(this.logPath, 'utf-8');
    } catch {
      return [];
    }
    const lines = content.split('\n').filter((l) => l.length > 0);
    return currentRunLines(lines).slice(-tailLines);
  }
}

/** What `update-run` of every version so far writes when it succeeds; `previousVersionOf` reads it back. */
export function updateSucceededLine(fromVersion: string, toVersion: string): string {
  return `Update succeeded: ${fromVersion} -> ${toVersion}`;
}

const SUCCESS_LINE = /^\[([^\]]*)\] Update succeeded: (\S+) -> (\S+)$/;

const RUN_START_LINE = /^\[[^\]]*\] Update started:/;

/** update.log is cumulative across runs; the current run starts at the last "Update started" line. */
export function currentRunLines(lines: string[]): string[] {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (RUN_START_LINE.test(lines[i])) return lines.slice(i);
  }
  return lines;
}
