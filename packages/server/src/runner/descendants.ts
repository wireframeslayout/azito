import { spawn } from 'child_process';
import { runCommandSpec } from '../shared/exec/runCommandSpec';
import { listProcessesWith, type ProcessEntry } from '../shared/os/processList';
import { followDescendants, type KnownDescendants } from '../shared/sessionRunner/descendants';

const LOOK_INTERVAL_MS = 5000;

export interface DescendantTrackerDeps {
  list(): Promise<ProcessEntry[]>;
  end(pid: number): void;
  /** Writes down who is left, for the hub: what is written is counted as running until it is gone. */
  record(descendants: { pid: number; startMs: number }[]): void;
}

export class DescendantTracker {
  private readonly known: KnownDescendants = new Map();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly rootPid: number, private readonly rootStartMs: number, private readonly deps: DescendantTrackerDeps) {}

  start(): void {
    this.timer = setInterval(() => void this.look().catch(() => undefined), LOOK_INTERVAL_MS);
    this.timer.unref();
  }

  /** After claude has exited: ends what it left, and records what is still there. A list that cannot be had keeps the record. */
  async finish(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const p of await this.look()) this.deps.end(p.pid);
    await this.look();
  }

  private async look(): Promise<ProcessEntry[]> {
    const alive = followDescendants(await this.deps.list(), this.rootPid, this.rootStartMs, this.known);
    this.deps.record([...this.known].map(([pid, startMs]) => ({ pid, startMs })));
    return alive;
  }
}

export function windowsDescendantDeps(systemRoot: string | undefined, record: DescendantTrackerDeps['record']): DescendantTrackerDeps {
  return {
    list: () => listProcessesWith('win32', (spec) => runCommandSpec(spec, { windows: true, systemRoot, git: null })),
    end: (pid) => {
      spawn('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
    },
    record,
  };
}
