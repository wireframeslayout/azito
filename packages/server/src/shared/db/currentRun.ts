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

// Every query that picks one of a task's runs by its number is here; runLookupRatchet fails on one written elsewhere.

/** The id of the newest run of a task that has started. A withdrawn run never started, so none is among these. */
export function lastStartedRunSql(taskId: string): string {
  return `(SELECT id FROM runs WHERE runs.task_id = ${taskId} AND started_at IS NOT NULL ORDER BY number DESC LIMIT 1)`;
}

/**
 * The id of the newest run of a task whose worktree was made, on the branch recorded with it. A run that has not started
 * only holds what it was handed.
 */
export function lastWorktreeRunSql(taskId: string): string {
  return `(SELECT id FROM runs WHERE runs.task_id = ${taskId} AND started_at IS NOT NULL
    AND worktree_path IS NOT NULL AND worktree_branch IS NOT NULL AND ${NOT_WITHDRAWN} ORDER BY number DESC LIMIT 1)`;
}

/**
 * The id of the newest run of a task that began and has a place for a worktree written on it: whose it says the worktree
 * is. A run that has not started is passed over: it made none.
 */
export function lastPlacedRunSql(taskId: string): string {
  return `(SELECT id FROM runs WHERE runs.task_id = ${taskId} AND started_at IS NOT NULL AND worktree_path IS NOT NULL
    AND ${NOT_WITHDRAWN} ORDER BY number DESC LIMIT 1)`;
}

/** The number of a task's next run: after every run there ever was, the withdrawn ones too. */
export function nextRunNumberSql(taskId: string): string {
  return `(SELECT COALESCE(MAX(number), 0) + 1 FROM runs WHERE runs.task_id = ${taskId})`;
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
