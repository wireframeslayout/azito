import type { IServerTransport } from '../servers/transport/ServerTransport';
import { isFullyQualifiedRef, normalizeBranchRef } from './assertSafeGitArgs';
import { combinedOutput, runGit } from './runGit';

/** A branch of this name, as a full ref so that a tag of the same name is never read in its place. */
export interface BranchRef {
  where: 'local' | 'origin';
  ref: string;
}

/** A name that cannot be the branch a worktree works on. */
export class UnusableBranchNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnusableBranchNameError';
  }
}

const FULL_COMMIT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const COMMIT_ID_LIKE = /^[0-9a-f]{4,64}$/;

/** git answers 1 for a ref that is not there; anything else is a repository that could not be read, not a missing branch. */
async function has(transport: IServerTransport, dir: string, ref: string): Promise<boolean> {
  const found = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', ref]);
  if (found.exitCode === 0) return true;
  if (found.exitCode === 1) return false;
  throw new Error(`git rev-parse failed: ${combinedOutput(found).trim()}`);
}

async function branchRef(transport: IServerTransport, dir: string, branch: string): Promise<BranchRef | null> {
  const local = `refs/heads/${branch}`;
  if (await has(transport, dir, local)) return { where: 'local', ref: local };
  const origin = `refs/remotes/origin/${branch}`;
  return await has(transport, dir, origin) ? { where: 'origin', ref: origin } : null;
}

/**
 * The branch a new worktree of a branch named by someone is made from: the branch here, else the one `origin` has. Null when
 * there is neither, and the branch is to be made. A name that means something other than a branch is refused.
 */
export async function namedBranchRef(transport: IServerTransport, dir: string, branch: string): Promise<BranchRef | null> {
  if (branch === 'HEAD') throw new UnusableBranchNameError('HEAD is not a branch name: name the branch itself');
  if (branch.startsWith('origin/') || isFullyQualifiedRef(branch)) {
    throw new UnusableBranchNameError(`${branch} is not a work branch name: name the branch without its "origin/" or "refs/" prefix`);
  }
  const found = await branchRef(transport, dir, branch);
  // Any answer but "that is a commit" leaves the name free for a new branch.
  if (found === null && COMMIT_ID_LIKE.test(branch)
    && (await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', `${branch}^{commit}`])).exitCode === 0) {
    throw new UnusableBranchNameError(`${branch} is a commit, not a branch name`);
  }
  return found;
}

/**
 * Where a new branch starts for the base asked for: a full commit ID as it is, `origin/x` as `origin` has it, else the branch
 * here and then `origin`'s. Null when there is no such branch: a tag or any other name of the base is never taken for it.
 */
export async function baseBranchRef(transport: IServerTransport, dir: string, base: string): Promise<BranchRef | { where: 'commit'; ref: string } | null> {
  if (FULL_COMMIT_ID.test(base)) return { where: 'commit', ref: base };
  const name = normalizeBranchRef(base);
  if (!name.startsWith('origin/')) return branchRef(transport, dir, name);
  const ref = `refs/remotes/${name}`;
  return await has(transport, dir, ref) ? { where: 'origin', ref } : null;
}
