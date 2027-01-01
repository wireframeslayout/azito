import type { LatestRun, SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import type { Thread } from '../../threads/Thread';
import type { StepRunner } from '../steps/StepRunner';
import { conversationsNamed, problem, type StartProblem } from './problems';

export interface ThreadProblemDeps {
  threads: Pick<SqliteThreadRepository, 'find'>;
  runs: Pick<SqliteRunRepository, 'latest' | 'batchOwner'>;
  runner: Pick<StepRunner, 'unstopped'>;
  /** Whether a Unit execution of the task is under way, which its run may not say yet. */
  isExecuting(taskId: number): boolean;
}

/** Whether the thread's newest run is at work or waits. */
export const isRunAtWork = (latest: LatestRun | null): boolean => (
  latest?.working === 1 || (latest?.engine === 'steps' && latest.status === 'open')
);

/**
 * Why no run can be started on the thread as it stands. `requestId` is the start's own, when it is one a batch asked for.
 */
export function threadProblems(thread: Thread, deps: ThreadProblemDeps, requestId: string | null = null): StartProblem[] {
  const problems: StartProblem[] = [];
  const parent = thread.parentId === null ? null : deps.threads.find(thread.parentId);
  if (thread.archivedAt !== null || (parent && parent.archivedAt !== null)) {
    problems.push(problem('thread_archived', 'The thread is archived: restore it first'));
  }
  if (thread.projectId === null) problems.push(problem('project_required', 'A workflow needs a thread of a project'));
  const owner = deps.runs.batchOwner(thread.id, requestId);
  if (owner !== null) problems.push(problem('owned_by_batch', `The thread is being carried out by the batch of thread ${owner}`, String(owner)));
  if (deps.isExecuting(thread.id) || isRunAtWork(deps.runs.latest(thread.id))) {
    problems.push(problem('run_active', 'A run of this thread is at work or waits: stop it or wait for it to end'));
  }
  // Also after a restart of the hub: a run that was stopped may still have a partner at work in its folder.
  const left = deps.runner.unstopped(thread.id);
  if (left.length > 0) problems.push(problem('steps_still_running', `Not known to have stopped: ${left.join('; ')}. Stop that run again`, conversationsNamed(left)));
  return problems;
}
