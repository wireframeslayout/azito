import type { ProcessEntry } from '../os/processList';

// What may be ended is told from process ID and start time together: an ID alone is reused. The tree only ever grows
// downward from processes that are alive now; a dead parent's ID says nothing about who started what, since another
// process may have had it in between (Windows keeps a dead parent's ID on its children).

export interface ProcessId {
  pid: number;
  startMs: number;
}

const isSame = (p: ProcessEntry, id: ProcessId, toleranceMs: number): boolean => (
  p.pid === id.pid && p.startMs !== null && Math.abs(p.startMs - id.startMs) <= toleranceMs
);

/** The processes that are `roots`, and everything living below them that started after its parent. */
export function livingTree(processes: ProcessEntry[], roots: ProcessId[], toleranceMs: number): ProcessEntry[] {
  const tree = new Map<number, ProcessEntry>();
  for (const p of processes) if (roots.some((root) => isSame(p, root, toleranceMs))) tree.set(p.pid, p);
  for (let found = true; found;) {
    found = false;
    for (const p of processes) {
      const parent = tree.get(p.ppid);
      if (tree.has(p.pid) || !parent || p.startMs === null || p.startMs < parent.startMs!) continue;
      tree.set(p.pid, p);
      found = true;
    }
  }
  return [...tree.values()];
}

/**
 * What names a process of `known` that is gone as its parent. It may have been left by it, or by a later process with the
 * same ID: it is only ever reported, never ended or counted.
 */
export function hangingFromDead(processes: ProcessEntry[], known: ProcessId[], toleranceMs: number): ProcessEntry[] {
  const dead = known.filter((id) => !processes.some((p) => isSame(p, id, toleranceMs)));
  return processes.filter((p) => (
    !known.some((id) => isSame(p, id, toleranceMs)) && p.startMs !== null && dead.some((id) => p.ppid === id.pid && p.startMs! >= id.startMs)
  ));
}
