// The number of a wait: that of the line of the task's record which began it. It is another one every time a task starts to
// wait, also for the same words, and it says nothing of what is asked.
import type { SqliteDatabase } from '../../shared/db/Database';

/** As `status_change` lines name the waits that are told of. */
export type WaitStatus = 'phase_review' | 'waiting_for_human' | 'pending_approval';

const WAIT_STATUSES: ReadonlySet<string> = new Set<WaitStatus>(['phase_review', 'waiting_for_human', 'pending_approval']);

// A line with a `reason` tells of a wait that was already there.
const BEGINS_A_WAIT = "type = 'status_change' AND json_valid(content) AND json_extract(content, '$.reason') IS NULL";

/** The latest wait of each status of these runs, keyed `<run>:<status>`, in one read. */
export function waitNumbers(db: SqliteDatabase, runIds: number[]): ReadonlyMap<string, number> {
  if (runIds.length === 0) return new Map();
  const rows = db.prepare(`
    SELECT run_id AS runId, json_extract(content, '$.status') AS status, MAX(id) AS waitNo FROM execution_log
    WHERE run_id IN (SELECT value FROM json_each(?)) AND ${BEGINS_A_WAIT} GROUP BY run_id, status
  `).all(JSON.stringify(runIds)) as Array<{ runId: number; status: string; waitNo: number }>;
  return new Map(rows.map((row) => [`${row.runId}:${row.status}`, row.waitNo]));
}

/** The wait a notice of this status of a task tells of; undefined where the status is no wait, or none is recorded. */
export function waitNumberOfTask(db: SqliteDatabase, taskId: number, status: string): number | undefined {
  if (!WAIT_STATUSES.has(status)) return undefined;
  const { waitNo } = db.prepare(`
    SELECT MAX(id) AS waitNo FROM execution_log WHERE task_id = ? AND ${BEGINS_A_WAIT} AND json_extract(content, '$.status') = ?
  `).get(taskId, status) as { waitNo: number | null };
  return waitNo ?? undefined;
}
