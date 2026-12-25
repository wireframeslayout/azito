import type { ProcessEntry } from '../os/processList';

// Windows has no process group to end, and a child that outlives its parent keeps the dead parent's ID. So every process
// seen to descend from claude is remembered, also after it is gone: its children can still be found through its ID.

/** pid → start time (epoch ms) of claude's descendants seen so far. */
export type KnownDescendants = Map<number, number>;

/** A start time read a moment apart may differ by this much. */
const START_SLACK_MS = 1000;

/**
 * Adds to `known` what now descends from `rootPid` or from one already known (dead ones too), and returns those of `known`
 * that are processes now.
 */
export function followDescendants(processes: ProcessEntry[], rootPid: number, rootStartMs: number, known: KnownDescendants): ProcessEntry[] {
  const alive = new Map(processes.map((p) => [p.pid, p]));
  const isChild = (p: ProcessEntry & { startMs: number }): boolean => {
    const parentStart = p.ppid === rootPid ? rootStartMs : known.get(p.ppid);
    if (parentStart === undefined || p.startMs < parentStart - START_SLACK_MS) return false;
    // The parent's ID is another process now: what started after it is that one's child.
    const now = alive.get(p.ppid)?.startMs;
    return now === undefined || now === null || Math.abs(now - parentStart) <= START_SLACK_MS || p.startMs < now;
  };
  for (let found = true; found;) {
    found = false;
    for (const p of processes) {
      if (p.pid === rootPid || known.has(p.pid) || p.startMs === null || !isChild({ ...p, startMs: p.startMs })) continue;
      known.set(p.pid, p.startMs);
      found = true;
    }
  }
  return processes.filter((p) => {
    const start = known.get(p.pid);
    return start !== undefined && p.startMs !== null && Math.abs(p.startMs - start) <= START_SLACK_MS;
  });
}
