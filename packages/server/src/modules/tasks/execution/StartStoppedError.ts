/** The start of a task's execution was stopped, or the task deleted, before its worker was at work. */
export class StartStoppedError extends Error {
  constructor(readonly taskId: number) {
    super(`The start of task ${taskId} was stopped`);
    this.name = 'StartStoppedError';
  }
}
