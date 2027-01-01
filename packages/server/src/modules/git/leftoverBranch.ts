import type { IServerTransport } from '../servers/transport/ServerTransport';
import { parseWorktreePorcelain } from './parseWorktreePorcelain';
import { combinedOutput, runGit } from './runGit';

/** What is under the name a new worktree's branch would take: nothing, a branch with no commit of its own, or work. */
export type LeftoverBranch = 'absent' | 'empty' | 'ahead';

/**
 * The one judgement of a branch an earlier run left, for what says before a start whether it can be and for what makes
 * the worktree. A branch that cannot be compared with the base is taken to hold work.
 */
export async function leftoverBranch(transport: IServerTransport, dir: string, branch: string, baseBranch: string): Promise<LeftoverBranch> {
  const found = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (found.exitCode !== 0 || !found.stdout.trim()) return 'absent';
  const own = await runGit(transport, dir, ['rev-list', '--count', `${baseBranch}..refs/heads/${branch}`]);
  return own.exitCode === 0 && own.stdout.trim() === '0' ? 'empty' : 'ahead';
}

/**
 * Moves a branch with no commit of its own up to where the base branch is now, so that work on it starts from what was
 * shown as the base. It is judged by the very commit it is moved from, and git moves it only while it is still there.
 */
export async function bringToBase(transport: IServerTransport, dir: string, branch: string, baseBranch: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const read = async (args: string[]): Promise<string> => {
    const result = await runGit(transport, dir, args);
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${combinedOutput(result).trim()}`);
    return result.stdout.trim();
  };
  const from = await read(['rev-parse', '--verify', ref]);
  const to = await read(['rev-parse', '--verify', `${baseBranch}^{commit}`]);
  if (from === to) return;
  if (await read(['rev-list', '--count', `${to}..${from}`]) !== '0') {
    throw new Error(`branch_moved: branch ${branch} holds commits that are not in ${baseBranch}. Nothing was changed`);
  }
  const moved = await runGit(transport, dir, ['update-ref', ref, to, from]);
  if (moved.exitCode !== 0) throw new Error(`branch_moved: branch ${branch} moved while it was looked at. Nothing was changed: ${combinedOutput(moved).trim()}`);
}

/**
 * Drops a branch that holds no commit of its own, that no worktree has checked out and that `origin` has not been sent.
 * git deletes it only while it is still where it was judged. False when it stays.
 */
export async function dropIfEmpty(transport: IServerTransport, dir: string, branch: string, baseBranch: string): Promise<boolean> {
  const ref = `refs/heads/${branch}`;
  const from = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', ref]);
  if (from.exitCode !== 0 || await leftoverBranch(transport, dir, branch, baseBranch) !== 'empty') return false;
  // 1: `origin` has no such branch. Anything else: it has, or that cannot be told.
  const sent = await runGit(transport, dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]);
  if (sent.exitCode !== 1) return false;
  const listed = await runGit(transport, dir, ['worktree', 'list', '--porcelain']);
  if (listed.exitCode !== 0 || parseWorktreePorcelain(listed.stdout, transport.files().platform).some((entry) => entry.branch === branch)) return false;
  return (await runGit(transport, dir, ['update-ref', '-d', ref, from.stdout.trim()])).exitCode === 0;
}
