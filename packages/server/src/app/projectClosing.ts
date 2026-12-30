import type { ThreadConversations } from '../modules/threads/ThreadConversations';
import type { ThreadGate } from '../modules/threads/ThreadGate';
import type { StepRunner } from '../modules/workflows/steps/StepRunner';

/** How a project is closed to starts while it is deleted: Unit executions and workflow runs go through the thread gate. */
export function closeProjectForDeletion(
  gate: Pick<ThreadGate, 'closeProject'>, runner: Pick<StepRunner, 'stopProject'>,
): (projectId: number) => Promise<{ left: string[]; reopen: () => void }> {
  return async (projectId) => {
    const reopen = await gate.closeProject(projectId);
    try {
      return { left: await runner.stopProject(projectId), reopen };
    } catch (err) {
      reopen();
      throw err;
    }
  };
}

/** A conversation takes no lock of a thread: it is refused where it is written down. */
export function conversationsOfOpenProjects(
  gate: Pick<ThreadGate, 'assertProjectOpen'>, threads: ThreadConversations,
): Pick<ThreadConversations, 'add' | 'archiveOne' | 'takeBack'> {
  return {
    add: (place, insert) => {
      gate.assertProjectOpen(place.projectId);
      return threads.add(place, insert);
    },
    archiveOne: (sessionId, archive) => threads.archiveOne(sessionId, archive),
    takeBack: (sessionId, unarchive) => threads.takeBack(sessionId, unarchive),
  };
}
