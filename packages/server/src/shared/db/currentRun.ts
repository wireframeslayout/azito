/** A successor set aside before it started (`end_reason` 'withdrawn') is kept for the audit trail and is nobody's current run. */
export const NOT_WITHDRAWN = "end_reason IS NOT 'withdrawn'";

/**
 * The id of the newest run of a task, as a subquery: what a row made for the task now (a window, a token, a supervisor launch,
 * a browser group) belongs to. `taskId` is an SQL expression or a `?`. NULL for no task and for a task with no run.
 * Writes of an operation already under way do not use this: they carry the run they began with.
 */
export function currentRunSql(taskId: string): string {
  return `(SELECT id FROM runs WHERE runs.task_id = ${taskId} AND ${NOT_WITHDRAWN} ORDER BY number DESC LIMIT 1)`;
}

/**
 * Whether the run `runId` (an SQL expression or a `?`, used twice) has been replaced: it is gone or withdrawn, or a later run
 * of its task has started. A successor that has not started - prepared, or waiting for an approval - replaces nothing: the earlier run's
 * worker is the one that is there, and what it reports is still its own.
 */
export function runReplacedSql(runId: string): string {
  return `(NOT EXISTS (SELECT 1 FROM runs own WHERE own.id = ${runId} AND own.${NOT_WITHDRAWN}) OR EXISTS (
    SELECT 1 FROM runs own JOIN runs later ON later.task_id = own.task_id AND later.number > own.number
    WHERE own.id = ${runId} AND later.started_at IS NOT NULL))`;
}
