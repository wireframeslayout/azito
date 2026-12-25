/** Thrown where an operation of a run that a later one has replaced would send, register or remove something. */
export class RunReplacedError extends Error {
  constructor(taskId: number, runId: number) {
    super(`Task ${taskId}: run ${runId} has been replaced by a later one`);
    this.name = 'RunReplacedError';
  }
}
