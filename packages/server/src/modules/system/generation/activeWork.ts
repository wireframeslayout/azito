import type { SqliteDatabase } from '../../../shared/db/Database';
import { isBareShellCommand } from '../../../shared/os/shellCommands';
import { NON_TERMINAL_TASK_STATUSES } from '../../tasks/TaskStatus';

/**
 * One kind of thing that can still be running or waiting. `find` answers one line per item and throws when it cannot look;
 * a new kind (a runner) is a new source.
 */
export interface ActiveWorkSource {
  name: string;
  find(): Promise<string[]>;
}

/** A source that cannot look is reported as such: "not seen" is never taken as "stopped". */
export async function findActiveWork(sources: readonly ActiveWorkSource[]): Promise<string[]> {
  const found: string[] = [];
  for (const source of sources) {
    try {
      found.push(...(await source.find()));
    } catch (err) {
      found.push(`${source.name}: could not be checked (${(err as Error).message})`);
    }
  }
  return found;
}

/** Where a person stops a workflow run: said wherever one stands in the way. */
export const STOP_WORKFLOW = 'press "Stop" in the thread\'s Workflow tab';

interface TaskRow {
  id: number;
  title: string;
  status: (typeof NON_TERMINAL_TASK_STATUSES)[number];
  /** Absent in a database from before workflows. */
  engine?: 'legacy' | 'steps';
}

export interface RunningWorkDetail {
  kind: 'thread' | 'workflow' | 'batch';
  threadId: number;
  title: string;
  status: TaskRow['status'];
  parentThreadId?: number;
  subThreadIds: number[];
  /** The English sentence, for the refusal of a client that only prints it. Not part of the answer's `activeWork`. */
  line: string;
}

/** What each status waits for, and where it is answered or stopped. */
const WORKFLOW_WAITS: Record<TaskRow['status'], string> = {
  running: `is running: ${STOP_WORKFLOW}`,
  in_progress: `is running: ${STOP_WORKFLOW}`,
  phase_review: `is waiting for you to confirm a step: answer it in Actions, or ${STOP_WORKFLOW}`,
  waiting_input: `is waiting for your answer to a question: answer it in Actions, or ${STOP_WORKFLOW}`,
};
const TASK_WAITS: Record<TaskRow['status'], string> = {
  // The task's screen has no button for this status; the menu of its window stops it.
  running: 'is running: choose "Stop operation" from the menu of its window',
  in_progress: 'is running: press "Stop" on the task\'s screen',
  phase_review: 'is waiting for its plan to be approved: approve or reject it on the task\'s screen',
  waiting_input: 'is waiting for your answer to a question: answer it on the task\'s screen',
};

/** The sub-threads the batches hold: which thread's batch holds each. Empty in a database from before batches. */
function heldByBatches(db: SqliteDatabase): ReadonlyMap<number, number> {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'run_items'").get() === undefined) return new Map();
  return new Map((db.prepare(`SELECT i.thread_id AS sub, r.task_id AS parent
    FROM run_items i JOIN run_steps s ON s.id = i.run_step_id JOIN runs r ON r.id = s.run_id WHERE i.ended_at IS NULL ORDER BY i.seq`)
    .all() as Array<{ sub: number; parent: number }>).map((row) => [row.sub, row.parent]));
}

function describeTask({ id, title, status, engine }: TaskRow, held: ReadonlyMap<number, number>): string {
  if (engine !== 'steps') return `task ${id} "${title}" ${TASK_WAITS[status]}`;
  const parent = held.get(id);
  if (parent !== undefined) {
    return `workflow of thread ${id} "${title}" (part of the batch of thread ${parent}: stopping there stops it) ${WORKFLOW_WAITS[status]}`;
  }
  const subs = [...held].filter(([, of]) => of === id).map(([sub]) => `#${sub}`);
  const what = subs.length === 0 ? 'workflow of thread' : `batch (sub-threads ${subs.join(', ')}) of thread`;
  return `${what} ${id} "${title}" ${WORKFLOW_WAITS[status]}`;
}

/** Tasks and workflows that are running or waiting for an answer, turns that have not ended, and questions not yet answered. */
export function databaseSources(db: SqliteDatabase): ActiveWorkSource[] {
  const rows = <Row>(sql: string): Promise<Row[]> =>
    Promise.resolve().then(() => db.prepare(sql).all(...NON_TERMINAL_TASK_STATUSES) as Row[]);
  const marks = NON_TERMINAL_TASK_STATUSES.map(() => '?').join(', ');
  return [
    {
      name: 'tasks',
      // A working status is only ever on a task's current run (a replaced run is closed as failed).
      find: async () => {
        const found = await rows<TaskRow>(
          `SELECT runs.*, tasks.id AS id, tasks.title FROM runs JOIN tasks ON tasks.id = runs.task_id WHERE runs.status IN (${marks}) ORDER BY tasks.id`,
        );
        const held = heldByBatches(db);
        return found.map((row) => describeTask(row, held));
      },
    },
    // A turn or a question left on a task that has ended is history: nothing waits for it, and it must not block for ever.
    {
      name: 'agent turns',
      find: async () => (await rows<{ task_id: number }>(
        `SELECT agent_turns.id, agent_turns.task_id FROM agent_turns JOIN runs ON runs.task_id = agent_turns.task_id WHERE agent_turns.status = 'running' AND runs.status IN (${marks})`,
      )).map((turn) => `a turn of task ${turn.task_id} has not ended`),
    },
    {
      name: 'unanswered questions',
      // A workflow's question is said by its own line above.
      find: async () => (await rows<{ task_id: number; engine?: string }>(
        `SELECT * FROM runs WHERE pending_questions IS NOT NULL AND pending_questions NOT IN ('', '[]') AND status IN (${marks})`,
      )).filter((run) => run.engine !== 'steps').map((run) => `task ${run.task_id} has a question waiting for an answer`),
    },
  ];
}

/** The tasks and workflows that are running or waiting, one line each. */
export function findRunningTasks(db: SqliteDatabase): Promise<string[]> {
  return findActiveWork(databaseSources(db).filter((source) => source.name === 'tasks'));
}

/** Structured thread/workflow blockers for the update screen; user-facing wording belongs to the client locale. */
export async function findRunningWork(db: SqliteDatabase): Promise<RunningWorkDetail[]> {
  const marks = NON_TERMINAL_TASK_STATUSES.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT runs.*, tasks.id AS id, tasks.title FROM runs JOIN tasks ON tasks.id = runs.task_id WHERE runs.status IN (${marks}) ORDER BY tasks.id`)
    .all(...NON_TERMINAL_TASK_STATUSES) as TaskRow[];
  const held = heldByBatches(db);
  return rows.map((row) => {
    const parentThreadId = held.get(row.id);
    const subThreadIds = [...held].filter(([, parent]) => parent === row.id).map(([sub]) => sub);
    const kind = row.engine !== 'steps' ? 'thread' : parentThreadId !== undefined ? 'workflow' : subThreadIds.length > 0 ? 'batch' : 'workflow';
    return { kind, threadId: row.id, title: row.title, status: row.status, ...(parentThreadId === undefined ? {} : { parentThreadId }), subThreadIds, line: describeTask(row, held) };
  });
}

/** A window an agent was started in, and how to see what its panes run now. */
export interface AgentWindow {
  label: string;
  server: string;
  /**
   * The foreground command of each pane; an empty list when the window is gone. `known: false` = the command is only the
   * one the pane was started with. Throws `ServerUnreachableError` when its server cannot be asked.
   */
  panes(): Promise<Array<{ command: string; known?: boolean }>>;
}

export class ServerUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServerUnreachableError';
  }
}

function describeFailure(window: AgentWindow, err: unknown): string {
  const hint = err instanceof ServerUnreachableError ? ` To go on without checking server ${window.server}: --accept-unreachable ${window.server}` : '';
  return `server ${window.server}, ${window.label}: could not be checked (${(err as Error).message}).${hint}`;
}

/**
 * Agents actually running: a pane of an agent window whose foreground is not a bare shell, or is not known (a supervisor or
 * a CLI may be in it). `accepted` names servers the operator says to go on without when they cannot be reached; what was
 * skipped is told to `skipped`.
 */
export function agentProcessSource(windows: () => AgentWindow[], accepted: ReadonlySet<string> = new Set(), skipped: (line: string) => void = () => undefined): ActiveWorkSource {
  return {
    name: 'agent processes',
    async find() {
      const found: string[] = [];
      for (const window of windows()) {
        try {
          const running = (await window.panes()).filter((pane) => pane.known === false || !isBareShellCommand(pane.command));
          if (running.length > 0) {
            const commands = running.map((pane) => (pane.known === false ? `an unknown process (started as ${pane.command})` : pane.command));
            found.push(`${window.label} is running ${commands.join(', ')}`);
          }
        } catch (err) {
          if (err instanceof ServerUnreachableError && accepted.has(window.server)) skipped(`${window.label} on ${window.server}: not checked (${err.message})`);
          else found.push(describeFailure(window, err));
        }
      }
      return found;
    },
  };
}
