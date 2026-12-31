import { formatWindowId } from '@azito/shared';
import type { SqliteDatabase } from '../../shared/db/Database';
import { STOP_WORKFLOW, type ActiveWorkSource } from '../system/generation/activeWork';
import { NON_TERMINAL_TASK_STATUSES } from '../tasks/TaskStatus';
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

/** Whether the Workflow tab has a "Stop" for a run the conversation works in: the run goes on, or a stop of it has not ended. */
function canStopFromWorkflowTab(db: SqliteDatabase, id: number): boolean {
  const runs = db.prepare(`
    SELECT DISTINCT r.id, r.status FROM run_steps s JOIN runs r ON r.id = s.run_id WHERE s.session_id = ?
  `).all(id) as { id: number; status: (typeof NON_TERMINAL_TASK_STATUSES)[number] }[];
  // Every column: a database an earlier version left has no `stop_pending`.
  const rows = db.prepare('SELECT * FROM run_steps WHERE run_id = ?');
  return runs.some((run) => NON_TERMINAL_TASK_STATUSES.includes(run.status)
    || (rows.all(run.id) as { stop_pending?: number }[]).some((row) => row.stop_pending === 1));
}

/** How a line names the conversation, and where it is stopped. */
function named(db: SqliteDatabase, id: number): { name: string; stop: string } {
  // Every column: a database an earlier version left has not all of them.
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as
    { number?: number; title?: string | null; task_id?: number; for_step?: number } | undefined;
  // A conversation outlives its thread (`task_id` is then NULL): there is no workflow tab to stop it from.
  const thread = session?.for_step
    ? db.prepare('SELECT title FROM tasks WHERE id = ?').get(session.task_id) as { title: string } | undefined
    : undefined;
  const label = session?.number ? `chat ${formatWindowId(session.number)}` : `conversation ${id}`;
  if (thread) {
    return {
      name: `a conversation of the workflow of thread ${session!.task_id} "${thread.title}"`,
      stop: canStopFromWorkflowTab(db, id) ? STOP_WORKFLOW : `open ${label} from its step in the thread's Workflow tab and stop it there`,
    };
  }
  const name = session?.title ? `${label} "${session.title}"` : label;
  return { name, stop: session?.for_step ? 'wait for it to end' : 'stop it in the chat' };
}

async function describeRunner(db: SqliteDatabase, runners: ConversationRunners, id: number): Promise<string | null> {
  const running = await runners.whatRuns(id);
  if (!running) return null;
  const state = await runners.probe(id);
  if (!state) return `${named(db, id).name}: ${running.reason}`;
  if (!state.busy) return null;
  const { name, stop } = named(db, id);
  const tasks = state.work.background.map((task) => task.description).join(', ');
  return tasks ? `${name} has background work running (${tasks}): ${stop}` : `${name} is working: ${stop}`;
}

/** Messages that have not ended and runners that are in a turn or have background tasks. (An idle runner is not work.) */
export function conversationWork(db: SqliteDatabase, runners: ConversationRunners): ActiveWorkSource {
  return {
    name: 'conversations',
    async find() {
      const lines = new Map<number, string>();
      const unfinished = db.prepare("SELECT DISTINCT session_id AS id FROM session_turns WHERE state IN ('accepted', 'running')").all() as { id: number }[];
      for (const { id } of unfinished) {
        const { name, stop } = named(db, id);
        lines.set(id, `${name} has a message that has not ended: ${stop}`);
      }
      const terminals = inTerminal(db);
      for (const id of await runners.storedSessionIds()) {
        if (terminals.has(id)) continue;
        const line = await describeRunner(db, runners, id);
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
