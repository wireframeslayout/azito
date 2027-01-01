import type { IServerTransport } from '../servers/transport/ServerTransport';
import { namedBranchRef, UnusableBranchNameError, type BranchRef } from './namedBranchRef';
import { combinedOutput, runGit } from './runGit';

export interface BaseCommitProblem {
  code: 'base_commit_missing' | 'base_commit_not_in_branch' | 'invalid_branch';
  message: string;
}

/**
 * Why work that is to start from `commit` cannot, or null. `branch` is the branch asked for, which is used as it is when
 * it exists and so has to hold the commit already; null when a new one is named.
 */
export async function baseCommitProblem(
  transport: IServerTransport, dir: string, commit: string, branch: string | null,
): Promise<BaseCommitProblem | null> {
  // The number itself has to come back: a branch or a tag of the same spelling, or a tag's own object, is not the commit.
  const found = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]);
  if (found.exitCode !== 0 || found.stdout.trim() !== commit) {
    return { code: 'base_commit_missing', message: `The repository has no commit ${commit}` };
  }
  let named: BranchRef | null;
  try {
    named = branch === null ? null : await namedBranchRef(transport, dir, branch);
  } catch (err) {
    if (!(err instanceof UnusableBranchNameError)) throw err;
    return { code: 'invalid_branch', message: err.message };
  }
  if (named === null) return null;
  const held = await runGit(transport, dir, ['merge-base', '--is-ancestor', commit, named.ref]);
  if (held.exitCode === 0) return null;
  if (held.exitCode !== 1) throw new Error(`git merge-base failed: ${combinedOutput(held).trim()}`);
  return { code: 'base_commit_not_in_branch', message: `Branch ${branch} does not hold commit ${commit}` };
}
