/** The task a start was asked for does not exist (it was deleted while the request waited). */
export class TaskNotFoundError extends Error {
  constructor() {
    super('Task not found');
    this.name = 'TaskNotFoundError';
  }
}
