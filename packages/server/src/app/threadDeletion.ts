import { AutomationError } from '../modules/automations/Automation';
import type { AutomationService } from '../modules/automations/AutomationService';
import type { NotificationBus } from '../modules/notifications/NotificationBus';
import type { TasksRouteOptions } from '../modules/tasks/routes';
import type { SqliteThreadRepository } from '../modules/threads/SqliteThreadRepository';
import { WorkflowRunError } from '../modules/workflows/start/WorkflowRunStarter';

/**
 * What the deletion of a thread asks of its automation, as the task routes take it. A sub-thread that is gone is said of
 * its parent: the list and the marks of its conversations still have it.
 */
export function threadDeletion(
  automations: Pick<AutomationService, 'deleteThread'>,
  threads: Pick<SqliteThreadRepository, 'find'>,
  bus: Pick<NotificationBus, 'emit'>,
): TasksRouteOptions['deleteThread'] {
  return async (threadId, running, actor, remove) => {
    const parentId = threads.find(threadId)?.parentId ?? null;
    try {
      await automations.deleteThread(threadId, running, actor, remove);
      return null;
    } catch (err) {
      if (err instanceof AutomationError) return { status: err.status, body: { error: err.message, code: err.code, ...err.details } };
      // A run of the automation that is not seen to have stopped.
      if (err instanceof WorkflowRunError) return { status: err.status, body: { error: err.message, code: err.code } };
      throw err;
    } finally {
      // Looked at again: a deletion that was refused leaves the thread there.
      if (parentId !== null && !threads.find(threadId)) bus.emit({ type: 'thread:updated', payload: { threadId: parentId } });
    }
  };
}
