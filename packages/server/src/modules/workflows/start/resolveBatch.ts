import type { WorkflowRunRequest } from '@azito/contract';
import type { IProjectServerRepository } from '../../projects/ProjectServer';
import type { ITaskRepository } from '../../tasks/Task';
import type { Thread } from '../../threads/Thread';
import type { SnapshotBatchItem } from '../snapshot/RunSnapshotContent';
import { problem, type StartProblem } from './problems';
import { inputPolicyProblem } from './resolveRunTarget';
import { threadProblems, type ThreadProblemDeps } from './threadProblems';

export interface BatchDeps extends ThreadProblemDeps {
  tasks: Pick<ITaskRepository, 'findThreadTask'>;
  projectServerRepo: IProjectServerRepository;
}

type AskedItem = NonNullable<WorkflowRunRequest['items']>[number];

/** A sub-thread's own reasons, as the reason of one item. */
const ITEM_CODES: Readonly<Record<string, string>> = {
  thread_archived: 'item_archived',
  run_active: 'item_run_active',
  steps_still_running: 'item_steps_still_running',
};

export function itemProblems(parent: Thread, threadId: number, serverName: string | null, deps: BatchDeps): StartProblem[] {
  const about = (found: StartProblem): StartProblem => ({ ...found, threadId });
  if (threadId === parent.id) return [about(problem('item_is_self', 'A thread cannot be one of its own sub-threads'))];
  const thread = deps.threads.find(threadId);
  const task = deps.tasks.findThreadTask(threadId);
  if (!thread || !task || thread.parentId !== parent.id) {
    return [about(problem('item_not_child', `Thread ${threadId} is not a sub-thread of this thread`))];
  }
  if (thread.projectId !== parent.projectId) {
    return [about(problem('item_project_mismatch', `Thread ${threadId} is of another project`))];
  }
  const found = threadProblems(thread, deps).map((each) => about({
    ...each, code: ITEM_CODES[each.code] ?? each.code, message: `Thread ${threadId}: ${each.message}`,
  }));
  const external = task.inputTrust === 'untrusted' ? { title: task.title, description: task.description ?? '' } : undefined;
  const policy = inputPolicyProblem(task, serverName, external, deps.projectServerRepo);
  return policy ? [...found, about(policy)] : found;
}

/**
 * The sub-threads asked for, as a run snapshot holds them, and why each cannot be carried out. All that were asked for
 * are listed, so that the rules between them see them all: one that does not exist has no text, and its problem keeps
 * the run from starting.
 */
export function resolveBatch(
  parent: Thread, asked: readonly AskedItem[], serverName: string | null, deps: BatchDeps,
): { items: SnapshotBatchItem[]; problems: StartProblem[] } {
  const items = asked.map(({ threadId, request, after }): SnapshotBatchItem => {
    const task = deps.tasks.findThreadTask(threadId);
    const untrusted = task?.inputTrust === 'untrusted';
    return {
      threadId,
      title: task ? task.title : '',
      request,
      after: [...after],
      inputTrust: untrusted ? 'untrusted' : 'trusted',
      selfReviewMaxAttempts: task ? task.selfReviewMaxAttempts : null,
      ...(task && untrusted && { external: { title: task.title, description: task.description ?? '' } }),
    };
  });
  // Said once for each thread: listing one twice is a reason of its own.
  const problems = [...new Set(asked.map((item) => item.threadId))]
    .flatMap((threadId) => itemProblems(parent, threadId, serverName, deps));
  return { items, problems };
}
