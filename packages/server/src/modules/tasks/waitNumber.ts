// The number of a wait: that of the line of the task's record which began it. It is another one every time a task starts to
// wait, also for the same words, and it says nothing of what is asked.
import type { SqliteDatabase } from '../../shared/db/Database';

/** As `status_change` lines name the waits that are told of. */
export type WaitStatus = 'phase_review' | 'waiting_for_human' | 'pending_approval';

const WAIT_STATUSES: ReadonlySet<string> = new Set<WaitStatus>(['phase_review', 'waiting_for_human', 'pending_approval']);

// A line with a `reason` tells of a wait that was already there.
const BEGINS_A_WAIT = "type = 'status_change' AND json_valid(content) AND json_extract(content, '$.reason') IS NULL";

// The table has no index: from its newest line, a wait that goes on now is found soon.
const latestWait = (owner: 'run_id' | 'task_id', id: string, status: string): string => `
  SELECT id FROM execution_log WHERE ${owner} = ${id} AND ${BEGINS_A_WAIT} AND json_extract(content, '$.status') = ${status}
  ORDER BY id DESC LIMIT 1`;

/** The number of the wait each of these runs is in, by run, in one query. */
export function waitNumbers(db: SqliteDatabase, waits: Array<{ runId: number; status: WaitStatus }>): ReadonlyMap<number, number> {
  if (waits.length === 0) return new Map();
  const rows = db.prepare(`
    SELECT value ->> 'runId' AS runId, (${latestWait('run_id', "wait.value ->> 'runId'", "wait.value ->> 'status'")}) AS waitNo
    FROM json_each(?) AS wait
  `).all(JSON.stringify(waits)) as Array<{ runId: number; waitNo: number | null }>;
  return new Map(rows.flatMap((row) => (row.waitNo === null ? [] : [[row.runId, row.waitNo]])));
}

/** The wait a notice of this status of a task tells of; undefined where the status is no wait, or none is recorded. */
export function waitNumberOfTask(db: SqliteDatabase, taskId: number, status: string): number | undefined {
  if (!WAIT_STATUSES.has(status)) return undefined;
  const row = db.prepare(latestWait('task_id', '?', '?')).get(taskId, status) as { id: number } | undefined;
  return row?.id;
}
