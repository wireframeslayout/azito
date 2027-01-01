import type { ITaskRepository } from '../Task';
import type { ProjectRepositoryWithToken as ProjectRepository } from '../../projects/Project';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import type { CreatePullRequestParams, RemotePullRequest } from '../../git/providers/types';
import type { AppendLogFn } from './WorkerWaiter';
import type { RunRef } from '../../runs/Run';

/** Minimal task fields needed to build a PR title/body/base. */
export interface PullRequestSourceTask {
  title: string;
  description: string | null;
  targetBranch: string | null;
}

/** The title and body of the PR the hub opens for a task. */
export function pullRequestContent(
  taskId: number, { title, description }: Pick<PullRequestSourceTask, 'title' | 'description'>,
): { title: string; body: string } {
  const descriptionExcerpt = description ? description.slice(0, 500) : '';
  return { title, body: [descriptionExcerpt, '----', `AZITO Task #${taskId}`].filter(Boolean).join('\n\n') };
}

/**
 * As `pullRequestContent`, for what someone outside asked: none of their words go into the title or the body, only the
 * issue's number. A forge reads words that close an issue in both.
 */
export function outsidePullRequestContent(taskId: number, issueNumber: number | null): { title: string; body: string } {
  const issue = issueNumber === null ? null : `Issue #${issueNumber}`;
  return {
    title: issue === null ? `AZITO task ${taskId}` : `${issue} (AZITO task ${taskId})`,
    body: [...(issue === null ? [] : [issue]), '----', `AZITO Task #${taskId}`].join('\n\n'),
  };
}

/** Looks before it makes one, so that asking again does not make a second. */
export async function findOrCreatePullRequest(
  find: () => Promise<RemotePullRequest | null>,
  create: (params: CreatePullRequestParams) => Promise<RemotePullRequest>,
  params: CreatePullRequestParams,
): Promise<{ pr: RemotePullRequest; created: boolean }> {
  const existing = await find();
  if (existing) return { pr: existing, created: false };
  return { pr: await create(params), created: true };
}

/**
 * Server-side PR/MR creation for the pushing phase (Issue: git provider
 * abstraction Phase 4-A — moved off the worker's push.sh so remote workers no
 * longer need a gh/glab CLI dependency).
 *
 * Idempotent by construction: `findOrCreatePullRequest` looks for the branch's PR first and
 * only creates when nothing exists, so a repeated call (the pushing
 * completion probe polls on an idle timeout) never double-creates.
 * Best-effort: a create failure (permissions, provider outage, missing repo
 * config) is logged and swallowed — push completion never depends on PR
 * creation succeeding.
 */
export class PullRequestCreator {
  constructor(
    private taskRepo: ITaskRepository,
    private gitProvider: GitProviderService,
    private appendLog: AppendLogFn,
  ) {}

  async ensureCreated(
    run: RunRef,
    unitId: number,
    repo: ProjectRepository | null,
    branch: string,
    task: PullRequestSourceTask,
  ): Promise<void> {
    const { taskId } = run;
    if (!repo || !repo.owner || !repo.repoName) return;
    try {
      const { pr, created } = await findOrCreatePullRequest(
        () => this.gitProvider.findPullRequestByBranch(repo, branch),
        (params) => this.gitProvider.createPullRequest(repo, params),
        { head: branch, base: task.targetBranch ?? undefined, ...pullRequestContent(taskId, task) },
      );
      if (!created) return;
      this.taskRepo.updateRun(run, { prUrl: pr.htmlUrl });
      this.appendLog(run, unitId, 'command', { type: 'pr_auto_created', prUrl: pr.htmlUrl });
    } catch (err) {
      this.appendLog(run, unitId, 'command', {
        type: 'pr_auto_create_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
