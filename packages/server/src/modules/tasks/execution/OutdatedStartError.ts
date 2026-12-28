/**
 * A start (follow-up or resume) was asked for based on a task state that was no longer true once its thread lock was
 * held: the run was replaced or the status had changed while it waited. Nothing of the start has been done.
 */
export class OutdatedStartError extends Error {
  constructor(taskId: number, reason: string) {
    super(`Task ${taskId}: ${reason}; nothing was started`);
    this.name = 'OutdatedStartError';
  }
}
