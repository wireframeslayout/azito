import { leftOfWorktree } from '../steps/stepFiles';
import type { SqliteDatabase } from '../../../shared/db/Database';
import type { ProjectRepository, ProjectRepositoryWithToken } from '../../projects/Project';
import type { RunRef } from '../../runs/Run';
import type { ITaskRepository } from '../../tasks/Task';
import { issueNumberIn } from '../../threads/issueSubthread';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { SqliteRunStepRepository } from '../steps/SqliteRunStepRepository';
import { batchPullRequestContent } from './batchPullRequest';
import { SqliteRunItemRepository } from './SqliteRunItemRepository';

/**
 * The title and body of the PR of a run with a batch, from what became of its sub-threads; null where the run has no
 * batch that is done, which has nothing to list. `repository` is the one the PR is opened in, of `repositories`.
 */
export function readBatchPullRequest(
  db: SqliteDatabase, run: RunRef, snapshot: WorkflowRunSnapshot, taskRepo: Pick<ITaskRepository, 'findThreadTask'>,
  repository: ProjectRepositoryWithToken, repositories: readonly ProjectRepository[],
): { title: string; body: string } | null {
  const step = snapshot.steps.find((each) => each.kind === 'threads');
  const row = step && new SqliteRunStepRepository(db).list(run.runId).filter((each) => each.stepId === step.id).at(-1);
  if (row?.state !== 'done') return null;
  const titles = new Map(snapshot.batch!.items.map((item) => [item.threadId, item.title]));
  const runItems = new SqliteRunItemRepository(db);
  const items = runItems.list(row.id).map((item) => {
    const childRunId = runItems.latestAttempt(runItems.origin(item.id))?.childRunId;
    const task = taskRepo.findThreadTask(item.threadId);
    return {
      threadId: item.threadId,
      title: titles.get(item.threadId)!,
      skipped: item.state === 'skipped',
      reason: item.reason,
      issueNumber: task ? issueNumberIn(task, repository, repositories) : null,
      leftFiles: childRunId ? leftOfWorktree(db, childRunId)?.total ?? 0 : 0,
    };
  });
  return batchPullRequestContent({
    taskId: run.taskId, title: snapshot.target.task.title, outside: snapshot.target.task.external !== undefined, items,
  });
}
