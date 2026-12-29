import { spawn } from 'child_process';
import { runCommandSpec } from '../shared/exec/runCommandSpec';
import { listProcessesWith, type ProcessEntry } from '../shared/os/processList';
import { hangingFromDead, livingTree, type ProcessId } from '../shared/sessionRunner/processTree';

// Windows has no process group to end. What descends from claude is looked at while it runs and remembered (ID and start
// time), so that it can still be ended when a parent in between is gone. A process born and orphaned between two looks
// cannot be followed.

const LOOK_INTERVAL_MS = 5000;
/** Two listings give the same process a start time this close. */
const START_SLACK_MS = 1000;

export interface DescendantTrackerDeps {
  list(): Promise<ProcessEntry[]>;
  end(pid: number): void;
  /** Writes down what was seen, for the hub. */
  record(descendants: ProcessId[]): void;
  /** Processes that may have been left behind and are not ended (their parent is gone, so nothing says they are ours). */
  maybeLeft(pids: number[]): void;
  /** The last look could not be made: the hub has to make it before it gives the conversation up. */
  unverified(): void;
}

const keyOf = (id: ProcessId): string => `${id.pid}@${id.startMs}`;

export class DescendantTracker {
  private readonly seen = new Map<string, ProcessId>();
  private root: ProcessId | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Looks and changes of the root happen one after another: a list is read against the root it was asked for. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private rootPid: number, private readonly deps: DescendantTrackerDeps) {}

  start(): void {
    const look = (): void => void this.look().catch(() => undefined);
    look();
    this.timer = setInterval(look, LOOK_INTERVAL_MS);
    this.timer.unref();
  }

  /** The harness runs another process now: what was below the one before is still followed. */
  moveTo(rootPid: number): void {
    void this.inOrder(async () => {
      if (this.root) this.seen.set(keyOf(this.root), this.root);
      this.root = null;
      this.rootPid = rootPid;
    });
    void this.look().catch(() => undefined);
  }

  /** Remembers what lives below claude, and below what was seen before; returns those processes. */
  look(): Promise<ProcessEntry[]> {
    return this.inOrder(async () => this.follow(await this.deps.list()));
  }

  private inOrder<T>(step: () => Promise<T>): Promise<T> {
    const next = this.queue.then(step);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** After claude has exited: ends what it left that can be told to be its own, and reports the rest. */
  async finish(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    try {
      for (const p of await this.look()) this.deps.end(p.pid);
      const processes = await this.deps.list();
      this.follow(processes);
      const known = [...(this.root ? [this.root] : []), ...this.seen.values()];
      const left = hangingFromDead(processes, known, START_SLACK_MS).map((p) => p.pid);
      if (left.length > 0) this.deps.maybeLeft(left);
    } catch {
      this.deps.unverified();
    }
  }

  private follow(processes: ProcessEntry[]): ProcessEntry[] {
    // claude is what has its ID at the first look, which is made as soon as it is started.
    const first = processes.find((p) => p.pid === this.rootPid);
    if (!this.root && first?.startMs != null) this.root = { pid: first.pid, startMs: first.startMs };
    const roots = [...(this.root ? [this.root] : []), ...this.seen.values()];
    const below = livingTree(processes, roots, START_SLACK_MS).filter((p) => p.pid !== this.rootPid);
    for (const p of below) {
      const id = { pid: p.pid, startMs: p.startMs! };
      this.seen.set(keyOf(id), id);
    }
    this.deps.record([...this.seen.values()]);
    return below;
  }
}

export function windowsDescendantDeps(
  systemRoot: string | undefined,
  report: Pick<DescendantTrackerDeps, 'record' | 'maybeLeft' | 'unverified'>,
): DescendantTrackerDeps {
  return {
    list: () => listProcessesWith('win32', (spec) => runCommandSpec(spec, { windows: true, systemRoot, git: null })),
    // One process at a time: `/T` would follow parent IDs of processes that are gone.
    end: (pid) => {
      spawn('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
    },
    ...report,
  };
}
