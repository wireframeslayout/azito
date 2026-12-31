import { AutomationError } from '../modules/automations/Automation';
import type { AutomationService } from '../modules/automations/AutomationService';
import type { TasksRouteOptions } from '../modules/tasks/routes';
import { WorkflowRunError } from '../modules/workflows/start/WorkflowRunStarter';

/** What the deletion of a thread asks of its automation, as the task routes take it. */
export function threadDeletion(automations: Pick<AutomationService, 'deleteThread'>): TasksRouteOptions['deleteThread'] {
  return async (threadId, running, actor, remove) => {
    try {
      await automations.deleteThread(threadId, running, actor, remove);
      return null;
    } catch (err) {
      if (err instanceof AutomationError) return { status: err.status, body: { error: err.message, code: err.code, ...err.details } };
      // A run of the automation that is not seen to have stopped.
      if (err instanceof WorkflowRunError) return { status: err.status, body: { error: err.message, code: err.code } };
      throw err;
    }
  };
}
