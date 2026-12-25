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

/** Tasks that are running or waiting for an answer, turns that have not ended, and questions not yet answered. */
export function databaseSources(db: SqliteDatabase): ActiveWorkSource[] {
  const lines = (sql: string, params: readonly string[], line: (row: Record<string, unknown>) => string): Promise<string[]> =>
    Promise.resolve().then(() => (db.prepare(sql).all(...params) as Array<Record<string, unknown>>).map(line));
  const marks = NON_TERMINAL_TASK_STATUSES.map(() => '?').join(', ');
  return [
    {
      name: 'tasks',
      find: () => lines(`SELECT id, status, title FROM tasks WHERE status IN (${marks})`, NON_TERMINAL_TASK_STATUSES, (t) => `task ${t.id} (${t.status}): ${t.title}`),
    },
    {
      name: 'agent turns',
      find: () => lines("SELECT id, task_id FROM agent_turns WHERE status = 'running'", [], (t) => `a turn of task ${t.task_id} has not ended`),
    },
    {
      name: 'unanswered questions',
      find: () => lines("SELECT id FROM tasks WHERE pending_questions IS NOT NULL AND pending_questions NOT IN ('', '[]')", [], (t) => `task ${t.id} has a question waiting for an answer`),
    },
  ];
}

/** A window an agent was started in, and how to see what its panes run now. */
export interface AgentWindow {
  label: string;
  /** The foreground commands of its panes; an empty list when the window is gone. Throws when it cannot be asked. */
  foregroundCommands(): Promise<string[]>;
}

/** Agents actually running: a pane of an agent window whose foreground is not a bare shell (a supervisor or a CLI). */
export function agentProcessSource(windows: () => AgentWindow[]): ActiveWorkSource {
  return {
    name: 'agent processes',
    async find() {
      const found: string[] = [];
      for (const window of windows()) {
        try {
          const running = (await window.foregroundCommands()).filter((command) => !isBareShellCommand(command));
          if (running.length > 0) found.push(`${window.label} is running ${running.join(', ')}`);
        } catch (err) {
          found.push(`${window.label}: could not be checked (${(err as Error).message})`);
        }
      }
      return found;
    },
  };
}
