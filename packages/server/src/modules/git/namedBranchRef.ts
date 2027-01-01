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

/** The commit a name other than a branch stands for, or null. */
async function commitOf(transport: IServerTransport, dir: string, name: string): Promise<string | null> {
  const found = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
  return found.exitCode === 0 ? found.stdout.trim() : null;
}

/**
 * The branch a new worktree of a branch named by someone is made from: the branch here, else the one `origin` has. Null when
 * there is neither, and the branch is to be made. A name that means something other than such a branch is refused.
 */
export async function namedBranchRef(transport: IServerTransport, dir: string, branch: string): Promise<BranchRef | null> {
  if (branch === 'HEAD') throw new UnusableBranchNameError('HEAD is not a branch name: name the branch itself');
  if (branch.startsWith('origin/') || isFullyQualifiedRef(branch)) {
    throw new UnusableBranchNameError(`${branch} is not a work branch name: name the branch without its "origin/" or "refs/" prefix`);
  }
  const found = await branchRef(transport, dir, branch);
  if (found !== null) return found;
  if (await has(transport, dir, `refs/remotes/${branch}`)) {
    throw new UnusableBranchNameError(`${branch} is not a work branch name: it is a branch of another remote, so name it without the remote`);
  }
  if (COMMIT_ID_LIKE.test(branch) && await commitOf(transport, dir, branch) !== null) {
    throw new UnusableBranchNameError(`${branch} is a commit, not a branch name`);
  }
  return null;
}

/** Where a new branch starts. `remote`: a branch of a remote other than `origin`. `commit`: not a branch at all. */
export interface BaseRef {
  where: 'local' | 'origin' | 'remote' | 'commit';
  ref: string;
}

/**
 * Where a new branch starts for the base asked for, read in this order so that a tag or a commit never replaces a branch of
 * the same name: the branch here, `origin`'s, another remote's (`upstream/x`), a tag, a commit ID. `origin/x` is `origin`'s
 * first, `heads/x` and `tags/x` are `x` when nothing is named as written, a full ref is what it names and `HEAD` is the repository's. Null when the name is none of these.
 */
export async function baseBranchRef(transport: IServerTransport, dir: string, base: string): Promise<BaseRef | null> {
  if (base === 'HEAD') return { where: 'commit', ref: base };
  if (isFullyQualifiedRef(base) && !base.startsWith('refs/heads/')) {
    const commit = await commitOf(transport, dir, base);
    return commit === null ? null : { where: 'commit', ref: commit };
  }
  // As written first: a branch may really be named `heads/x`. Only when there is none is the leading `heads/` taken off.
  const written = normalizeBranchRef(base);
  const short = written.replace(/^heads\//, '');
  const names = [...new Set([written, short])];
  for (const name of names) {
    if (name.startsWith('origin/') && await has(transport, dir, `refs/remotes/${name}`)) return { where: 'origin', ref: `refs/remotes/${name}` };
    const branch = await branchRef(transport, dir, name);
    if (branch !== null) return branch;
    const remote = `refs/remotes/${name}`;
    if (await has(transport, dir, remote)) return { where: 'remote', ref: remote };
  }
  // `tags/x` written by hand is the tag `x`, when no branch and no tag is named as written.
  for (const name of [...new Set([...names, written.replace(/^tags\//, '')])]) {
    const tagged = await commitOf(transport, dir, `refs/tags/${name}`);
    if (tagged !== null) return { where: 'commit', ref: tagged };
  }
  const commit = COMMIT_ID_LIKE.test(short) ? await commitOf(transport, dir, short) : null;
  return commit === null ? null : { where: 'commit', ref: commit };
}

/**
 * The branch of `origin` that a base names, by its name there, or null (a tag, a commit, a branch `origin` does not have):
 * only against such a branch can a PR be opened.
 */
export async function originBranchName(transport: IServerTransport, dir: string, base: string): Promise<string | null> {
  // A folder that is no repository has no branches; that it is none is said by the check of the worktree.
  if ((await runGit(transport, dir, ['rev-parse', '--git-dir'])).exitCode !== 0) return null;
  const found = await baseBranchRef(transport, dir, base);
  if (found === null || found.where === 'remote' || found.where === 'commit') return null;
  const name = found.ref.replace(/^refs\/(?:heads|remotes\/origin)\//, '');
  return await has(transport, dir, `refs/remotes/origin/${name}`) ? name : null;
}
