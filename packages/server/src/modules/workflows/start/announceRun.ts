import type { NotificationBus } from '../../notifications/NotificationBus';
import type { ITaskRepository } from '../../tasks/Task';
import type { TaskStatus } from '../../tasks/TaskStatus';

/**
 * The statuses a screen notifies of: started, finished, stopped or failed. What waits for a person is in the list of
 * waiting items, and a `task:status` of it would be a second notice.
 */
const NOTIFIED: ReadonlySet<TaskStatus> = new Set(['running', 'review', 'failed']);

export type AnnounceRun = (threadId: number, status: TaskStatus | null) => void;

/** Tells the screens that a workflow run of a thread has moved; `status` is null when only its steps have. */
export function runAnnouncer(bus: NotificationBus, tasks: Pick<ITaskRepository, 'findThreadTask'>): AnnounceRun {
  return (threadId, status) => {
    bus.emit({ type: 'thread:updated', payload: { threadId } });
    if (status === null || !NOTIFIED.has(status)) return;
    const task = tasks.findThreadTask(threadId);
    bus.emit({ type: 'task:status', payload: { taskId: threadId, status, title: task?.title, projectId: task?.projectId ?? undefined } });
  };
}
