import type { SqliteDatabase } from '../../../shared/db/Database';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import type { RemotePullRequest } from '../../git/providers/types';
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

/** The open pull request of a branch of the repository itself: one of a fork's branch of the same name is not it. */
export async function findOwnPullRequest(
  gitProvider: PullRequestDeps['gitProvider'], repository: ProjectRepositoryWithToken, branch: string,
): Promise<RemotePullRequest | null> {
  const found = await gitProvider.findPullRequestByBranch(repository, branch);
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
export async function recordPullRequest(db: SqliteDatabase, run: RunRef, deps: PullRequestDeps): Promise<boolean> {
  const snapshot = new SqliteStepsRunStore(db).snapshot(run);
  const asked = snapshot?.target.repository;
  if (!snapshot || !asked || snapshot.target.task.skipPr) return false;
  const rows = new SqliteRunStepRepository(db).list(run.runId);
  const pushed = snapshot.steps.some((step) => 'verify' in step && step.verify === 'push'
    && rows.filter((row) => row.stepId === step.id).at(-1)?.state === 'done');
  if (!pushed) return false;
  const { branch } = db.prepare('SELECT worktree_branch AS branch FROM runs WHERE id = ?').get(run.runId) as { branch: string | null };
  const repository = deps.projectRepo.findRepositoryById(asked.id);
  // One that has since been pointed elsewhere is not the one the branch was pushed to.
  if (!branch || !repository || repository.owner !== asked.owner || repository.repoName !== asked.repoName) return false;
  const found = await findOwnPullRequest(deps.gitProvider, repository, branch);
  if (!found) return false;
  setRunPullRequest(db, run, found.htmlUrl);
  return true;
}
