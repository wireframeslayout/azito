// Ends processes of one machine that were seen before: the hub's own, and an agent server's (at the hub's asking).
import type { ProcessEntry } from '../../../shared/os/processList';
import { livingTree, untoldOf, type ProcessId } from '../../../shared/sessionRunner/processTree';

/** The same tolerance as for a runner's processes: a start time within this is the same process. */
const START_TOLERANCE_MS = 5000;
const END_WAIT_MS = 5000;
const END_POLL_MS = 100;

/** Ends these processes and what runs below them; rejects when one stays. */
export async function endProcesses(list: () => Promise<ProcessEntry[]>, processes: readonly ProcessId[]): Promise<void> {
  const look = async () => {
    const listed = await list();
    const tree = livingTree(listed, [...processes], START_TOLERANCE_MS);
    return { tree, untold: untoldOf(listed, [...processes], tree) };
  };
  const left = async () => { const { tree, untold } = await look(); return [...tree, ...untold]; };
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    // Looked at again each time: an ID is signalled only while it is still the process that was seen.
    for (const p of (await look()).tree) signalProcess(p.pid, signal);
    const deadline = Date.now() + END_WAIT_MS;
    while ((await left()).length > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, END_POLL_MS));
    if ((await left()).length === 0) return;
  }
  throw new Error('The claude in the window did not end');
}

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // It ended in between.
  }
}
