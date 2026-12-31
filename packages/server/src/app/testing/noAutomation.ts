import type { TasksRouteOptions } from '../../modules/tasks/routes';

/** The deletion of a thread no automation is on. */
export const noAutomation: TasksRouteOptions['deleteThread'] = async (_threadId, _running, _actor, remove) => {
  await remove();
  return null;
};
