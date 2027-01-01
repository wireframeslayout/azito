import type { ProjectLeftBehindView, UnclosedWindowView, UnendedConversationView, UnitPlaceView } from '@azito/contract';
import { unclosedWindowText } from '../modules/tasks/execution/unclosedWindowText';
import type { ProjectClosing, ProjectClosingOptions, ProjectDeletionRefusal } from '../modules/projects/ProjectClosing';
import type { SessionPutAway } from '../modules/sessions/SessionPutAway';
import type { ITaskRepository } from '../modules/tasks/Task';
import type { TaskCleanupService } from '../modules/tasks/TaskCleanupService';
import type { ExecuteTaskUseCase } from '../modules/tasks/execution/ExecuteTaskUseCase';
import type { SqliteThreadRepository } from '../modules/threads/SqliteThreadRepository';
import type { ThreadConversations } from '../modules/threads/ThreadConversations';
import type { ThreadGate } from '../modules/threads/ThreadGate';
import type { StepRunner } from '../modules/workflows/steps/StepRunner';
import { mapWithConcurrency } from '../shared/utils/mapWithConcurrency';

/** How many threads are looked at with git at once. */
const THREADS_AT_ONCE = 4;

export interface ProjectClosingDeps {
  gate: Pick<ThreadGate, 'closeProject'>;
  runner: Pick<StepRunner, 'stopProject' | 'stopAndLetGo'>;
  tasks: Pick<ITaskRepository, 'stepsHold'>;
  /** Every row of a project, also a thread never run, which the task lists leave out. */
  threads: Pick<SqliteThreadRepository, 'list'>;
  executions: Pick<ExecuteTaskUseCase, 'stopByTaskId' | 'stopSettled'>;
  conversations: Pick<SessionPutAway, 'endForDeletion' | 'heldByTerminals' | 'refusingByTerminals'>;
  worktrees: Pick<TaskCleanupService, 'removeStepsWorktreeOf'>;
  unitPlaces(taskId: number): Promise<UnitPlaceView[]>;
}

const stepsRefusal = (left: string[], conversations: UnendedConversationView[]): ProjectDeletionRefusal => ({
  error: `A workflow run has not stopped: ${left.join('; ')}`, code: 'steps_still_running', conversations,
});

const startRefusal = (windows: UnclosedWindowView[]): ProjectDeletionRefusal => ({
  error: `A stopped start has not ended: ${windows.map(unclosedWindowText).join('; ')}`, code: 'start_not_stopped', conversations: [], windows,
});

function conversationsRefusal(left: UnendedConversationView[]): ProjectDeletionRefusal {
  return {
    error: `Conversations could not be stopped: ${left.map((c) => `W-${c.number} on ${c.serverName} (${c.detail})`).join('; ')}`,
    code: left.every((c) => c.reason === 'unreachable') ? 'conversations_unreachable' : 'conversations_still_running',
    conversations: left,
  };
}

/** Removes the run worktrees that hold nothing, and lists what stays. Asked once everything has stopped. */
async function clearPlaces(
  { worktrees, unitPlaces }: ProjectClosingDeps, projectId: number, threadIds: number[], notStopped: UnendedConversationView[],
): Promise<ProjectLeftBehindView | null> {
  const places = await mapWithConcurrency(threadIds, THREADS_AT_ONCE, async (threadId) => {
    const kept = await worktrees.removeStepsWorktreeOf({ taskId: threadId, deletingProjectId: projectId });
    return { threadId, kept, units: await unitPlaces(threadId) };
  });
  const leftBehind: ProjectLeftBehindView = {
    worktrees: places.flatMap(({ threadId, kept }) => (kept
      ? [{ threadId, path: kept.path, reason: kept.reason, code: kept.code, detail: kept.detail }]
      : [])),
    unitPlaces: places.flatMap(({ units }) => units),
    conversations: notStopped,
  };
  return Object.values(leftBehind).some((list) => list.length > 0) ? leftBehind : null;
}

/** Stops the runs, then ends the conversations, then clears the folders: each only once the one before is done. */
async function stopAndClear(deps: ProjectClosingDeps, projectId: number, threadIds: number[], options: ProjectClosingOptions) {
  const { runner, conversations } = deps;
  const running = await runner.stopProject(projectId);
  // One thread after another: all that was running has stopped, and this only ends what is left idle.
  for (const threadId of running.length > 0 ? [] : threadIds) running.push(...await runner.stopAndLetGo(threadId));
  if (running.length > 0) return { refused: stepsRefusal(running, conversations.heldByTerminals(projectId)) };
  const { left, notStopped } = await conversations.endForDeletion(projectId, options);
  if (left.length > 0) return { refused: conversationsRefusal(left) };
  return { refused: null, leftBehind: await clearPlaces(deps, projectId, threadIds, notStopped) };
}

/**
 * How a project is closed to starts while it is deleted: Unit executions and workflow runs go through the thread gate.
 * The caller deletes it unless refused, and calls `reopen` either way.
 */
export function closeProjectForDeletion(deps: ProjectClosingDeps): (projectId: number, options: ProjectClosingOptions) => Promise<ProjectClosing> {
  const { gate, tasks, threads, executions } = deps;
  return async (projectId, options) => {
    // A refusal that can be known now stops nothing: what is at work would be lost for a deletion that does not happen.
    const held = await deps.conversations.refusingByTerminals(projectId);
    if (held.length > 0) return { refused: conversationsRefusal(held), reopen: () => {} };
    // Before any lock: a start in progress holds its thread's until its worker is up, and is to be stopped now.
    for (const thread of threads.list({ projectId })) executions.stopByTaskId(thread.id);
    // Only a task with a workflow run is waited for; a first run being made looks again where it is written down.
    const reopen = await gate.closeProject(projectId, (threadId) => tasks.stepsHold(threadId) !== null);
    try {
      const threadIds = threads.list({ projectId }).map((thread) => thread.id);
      // Once more, for one that began before the project was closed. A stopped start takes back what it made before the rows
      // that say so are deleted.
      for (const threadId of threadIds) executions.stopByTaskId(threadId);
      const unstopped = (await Promise.all(threadIds.map((threadId) => executions.stopSettled(threadId)))).filter((said) => said !== null);
      if (unstopped.length > 0) return { refused: startRefusal(unstopped), reopen };
      return { ...await stopAndClear(deps, projectId, threadIds, options), reopen };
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
