import { repositoryIdentityChanged, type RepositoryIdentity } from '@azito/shared';
import type { SqliteDatabase } from '../../../shared/db/Database';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import type { RemotePullRequest, RequestOptions } from '../../git/providers/types';
import { redactGitUrlCredentials } from '../../git/redactGitUrlCredentials';
import type { IProjectRepository, ProjectRepositoryWithToken } from '../../projects/Project';
import type { RunRef } from '../../runs/Run';
import { writeStepsRun } from '../../runs/runWrite';
import { SqliteThreadReferenceRepository } from '../../threads/references/SqliteThreadReferenceRepository';
import { SqliteRunStepRepository } from './SqliteRunStepRepository';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';

export interface PullRequestDeps {
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  gitProvider: Pick<GitProviderService, 'findPullRequestByBranch'>;
}

/** What the recording at the end of a run needs besides: where the work of the run is. */
export interface RecordPullRequestDeps extends PullRequestDeps {
  gitProvider: Pick<GitProviderService, 'findPullRequestByBranch' | 'getBranchHeadSha'>;
  /** The commit checked out in a folder of the server; rejects when it cannot be read. */
  headOf(serverName: string, path: string): Promise<string>;
}

/** Whether the registered repository still points where it did when the run was started: remote, service, owner and name. */
export function isRepositoryOfStart(asked: RepositoryIdentity, now: ProjectRepositoryWithToken): boolean {
  return !repositoryIdentityChanged(asked, now);
}

/** What of a provider's answer may be kept as the URL of a pull request: a web address, without a user or a key. Else null. */
export function pullRequestUrl(said: unknown): string | null {
  return typeof said === 'string' && /^https?:\/\//i.test(said) && URL.canParse(said) ? redactGitUrlCredentials(said) : null;
}

/** The open pull request of a branch of the repository itself: one of a fork's branch of the same name is not it. */
export async function findOwnPullRequest(
  gitProvider: PullRequestDeps['gitProvider'], repository: ProjectRepositoryWithToken, branch: string, opts?: RequestOptions,
): Promise<RemotePullRequest | null> {
  const found = await gitProvider.findPullRequestByBranch(repository, branch, opts);
  return found && found.headBranch === branch && found.fromFork === false ? found : null;
}

export function setRunPullRequest(db: SqliteDatabase, run: RunRef, url: string): void {
  writeStepsRun(db, run, () => {
    db.prepare('UPDATE runs SET pr_url = ? WHERE id = ?').run(url, run.runId);
    // The thread lists the pull requests of its runs.
    new SqliteThreadReferenceRepository(db).syncAutomatic(run.taskId);
  });
}

/**
 * Records on a run that is over the open pull request of its work branch, where a step of it that pushes is done. Only the
 * registered repository the run was started with is asked, and only for a branch of its own: where that cannot be told,
 * nothing is recorded. The run's outcome is not changed by it. True when something was written.
 */
export async function recordPullRequest(db: SqliteDatabase, run: RunRef, deps: RecordPullRequestDeps): Promise<boolean> {
  const snapshot = new SqliteStepsRunStore(db).snapshot(run);
  const asked = snapshot?.target.repository;
  if (!snapshot || !asked || snapshot.target.task.skipPr) return false;
  const rows = new SqliteRunStepRepository(db).list(run.runId);
  const pushed = snapshot.steps.some((step) => 'verify' in step && step.verify === 'push'
    && rows.filter((row) => row.stepId === step.id).at(-1)?.state === 'done');
  if (!pushed) return false;
  const { branch, path } = db.prepare('SELECT worktree_branch AS branch, worktree_path AS path FROM runs WHERE id = ?')
    .get(run.runId) as { branch: string | null; path: string | null };
  const repository = deps.projectRepo.findRepositoryById(asked.id);
  // One that has since been pointed elsewhere is not the one the branch was pushed to.
  if (!branch || !path || !repository || !isRepositoryOfStart(asked, repository)) return false;
  const found = await findOwnPullRequest(deps.gitProvider, repository, branch);
  const url = found && pullRequestUrl(found.htmlUrl);
  if (!url) return false;
  // A PR of the same branch name can be of other work: only one whose branch is where the run's work is belongs to it.
  if (await deps.gitProvider.getBranchHeadSha(repository, branch) !== await deps.headOf(snapshot.target.server.name!, path)) return false;
  setRunPullRequest(db, run, url);
  return true;
}
