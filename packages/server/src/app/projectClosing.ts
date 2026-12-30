import type { ITaskRepository } from '../modules/tasks/Task';
import type { ExecuteTaskUseCase } from '../modules/tasks/execution/ExecuteTaskUseCase';
import type { SqliteThreadRepository } from '../modules/threads/SqliteThreadRepository';
import type { ThreadConversations } from '../modules/threads/ThreadConversations';
import type { ThreadGate } from '../modules/threads/ThreadGate';
import type { StepRunner } from '../modules/workflows/steps/StepRunner';

export interface ProjectClosingDeps {
  gate: Pick<ThreadGate, 'closeProject'>;
  runner: Pick<StepRunner, 'stopProject'>;
  tasks: Pick<ITaskRepository, 'stepsHold'>;
  /** Every row of a project, also a thread never run, which the task lists leave out. */
  threads: Pick<SqliteThreadRepository, 'list'>;
  executions: Pick<ExecuteTaskUseCase, 'stopByTaskId'>;
}

/** How a project is closed to starts while it is deleted: Unit executions and workflow runs go through the thread gate. */
export function closeProjectForDeletion(
  { gate, runner, tasks, threads, executions }: ProjectClosingDeps,
): (projectId: number) => Promise<{ left: string[]; reopen: () => void }> {
  return async (projectId) => {
    // Before any lock: a start in progress holds its thread's until its worker is up, and is to be stopped now.
    for (const thread of threads.list({ projectId })) executions.stopByTaskId(thread.id);
    // Only a task with a workflow run is waited for; a first run being made looks again where it is written down.
    const reopen = await gate.closeProject(projectId, (threadId) => tasks.stepsHold(threadId) !== null);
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
