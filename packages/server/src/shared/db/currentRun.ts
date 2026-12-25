/**
 * The id of the newest run of a task, as a subquery: what a row made for the task now (a window, a token, a supervisor launch,
 * a browser group) belongs to. `taskId` is an SQL expression or a `?`. NULL for no task and for a task with no run.
 * Writes of an operation already under way do not use this: they carry the run they began with.
 */
export function currentRunSql(taskId: string): string {
  return `(SELECT id FROM runs WHERE runs.task_id = ${taskId} ORDER BY number DESC LIMIT 1)`;
}
