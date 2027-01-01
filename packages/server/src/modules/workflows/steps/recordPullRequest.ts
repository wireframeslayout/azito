import type { SqliteDatabase } from '../../../shared/db/Database';
import type { GitProviderService } from '../../git/providers/GitProviderService';
import type { IProjectRepository } from '../../projects/Project';
import type { RunRef } from '../../runs/Run';
import { writeStepsRun } from '../../runs/runWrite';
import { SqliteThreadReferenceRepository } from '../../threads/references/SqliteThreadReferenceRepository';
import { SqliteRunStepRepository } from './SqliteRunStepRepository';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';

export interface PullRequestDeps {
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  gitProvider: Pick<GitProviderService, 'findPullRequestByBranch'>;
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
  const found = await deps.gitProvider.findPullRequestByBranch(repository, branch);
  if (!found || found.headBranch !== branch || found.fromFork !== false) return false;
  writeStepsRun(db, run, () => {
    db.prepare('UPDATE runs SET pr_url = ? WHERE id = ?').run(found.htmlUrl, run.runId);
    // The thread lists the pull requests of its runs.
    new SqliteThreadReferenceRepository(db).syncAutomatic(run.taskId);
  });
  return true;
}
