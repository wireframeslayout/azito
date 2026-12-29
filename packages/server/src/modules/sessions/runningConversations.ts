import type { SqliteDatabase } from '../../shared/db/Database';
import type { ActiveWorkSource } from '../system/generation/activeWork';
import type { IRunnerHost } from './host/IRunnerHost';

/** What is asked of the runners, of this machine or of every machine. */
export type ConversationRunners = Pick<IRunnerHost, 'storedSessionIds' | 'whatRuns' | 'isRunning' | 'probe' | 'stop'>;

// What `azito rollback` must know and do about conversations: an earlier version knows nothing of them, so none may be
// working when it is switched to, and no runner may be left.

/** How long an idle runner gets to end. */
const STOP_WAIT_MS = 20_000;
const POLL_MS = 100;

/** A conversation a terminal has: what runs for it is that window's, like any other terminal. */
function inTerminal(db: SqliteDatabase): Set<number> {
  return new Set((db.prepare("SELECT id FROM sessions WHERE owner = 'cli'").all() as { id: number }[]).map((row) => row.id));
}

async function describeRunner(runners: ConversationRunners, id: number): Promise<string | null> {
  const running = await runners.whatRuns(id);
  if (!running) return null;
  const state = await runners.probe(id);
  if (!state) return `conversation ${id}: ${running.reason}`;
  if (!state.busy) return null;
  const tasks = state.work.background.map((task) => task.description).join(', ');
  return tasks ? `conversation ${id} has background work running: ${tasks}` : `conversation ${id} is working`;
}

/** Messages that have not ended and runners that are in a turn or have background tasks. (An idle runner is not work.) */
export function conversationWork(db: SqliteDatabase, runners: ConversationRunners): ActiveWorkSource {
  return {
    name: 'conversations',
    async find() {
      const lines = new Map<number, string>();
      const unfinished = db.prepare("SELECT DISTINCT session_id AS id FROM session_turns WHERE state IN ('accepted', 'running')").all() as { id: number }[];
      for (const { id } of unfinished) lines.set(id, `conversation ${id} has a message that has not ended`);
      const terminals = inTerminal(db);
      for (const id of await runners.storedSessionIds()) {
        if (terminals.has(id)) continue;
        const line = await describeRunner(runners, id);
        if (line) lines.set(id, line);
      }
      return [...lines.values()];
    },
  };
}

/**
 * Ends the runners that are left. Each is asked to end only if it is idle (the look before may be out of date), and one
 * that does not end makes this throw: the version is not switched then.
 */
export async function stopRunners(db: SqliteDatabase, runners: ConversationRunners, log: (line: string) => void): Promise<void> {
  const terminals = inTerminal(db);
  let scheduled = 0;
  for (const id of await runners.storedSessionIds()) {
    if (terminals.has(id) || !(await runners.isRunning(id))) continue;
    // An older runner says nothing of schedules.
    const work = (await runners.probe(id))?.work;
    if (work && (work.schedules?.length || work.schedulesUnknown)) scheduled += 1;
    await runners.stop(id, true);
    const deadline = Date.now() + STOP_WAIT_MS;
    while (await runners.isRunning(id)) {
      if (Date.now() > deadline) throw new Error(`The process of conversation ${id} did not end`);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }
  if (scheduled > 0) log(`${scheduled} conversation(s) with scheduled tasks were ended.`);
}
