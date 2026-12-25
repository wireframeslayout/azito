import { spawn } from 'child_process';
import { runCommandSpec } from '../shared/exec/runCommandSpec';
import { listProcessesWith, type ProcessEntry } from '../shared/os/processList';

// Windows has no process group to end. A child of claude that outlives it keeps the dead parent's ID as its parent, but a
// grandchild whose own parent died too can only be found if it was seen while the chain was whole, so the tree is looked at
// while claude runs and remembered.

/** pid → start time (epoch ms) of a process that was seen to descend from claude. */
export type KnownDescendants = Map<number, number>;

/** A start time read a moment apart may differ by this much. */
const START_SLACK_MS = 1000;
const LOOK_INTERVAL_MS = 5000;

/** Adds what now descends from `rootPid` (or from one already known) and returns those that are still processes. */
export function followDescendants(processes: ProcessEntry[], rootPid: number, rootStartMs: number, known: KnownDescendants): ProcessEntry[] {
  const alive = new Map(processes.map((p) => [p.pid, p]));
  for (const [pid, startMs] of known) {
    const now = alive.get(pid)?.startMs;
    if (now === undefined || now === null || Math.abs(now - startMs) > START_SLACK_MS) known.delete(pid);
  }
  for (let found = true; found;) {
    found = false;
    for (const p of processes) {
      // A process that started before claude is not its child, whatever the reused parent ID says.
      if (known.has(p.pid) || p.startMs === null || p.startMs < rootStartMs - START_SLACK_MS) continue;
      if (p.ppid !== rootPid && !known.has(p.ppid)) continue;
      known.set(p.pid, p.startMs);
      found = true;
    }
  }
  return [...known.keys()].map((pid) => alive.get(pid)!);
}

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
