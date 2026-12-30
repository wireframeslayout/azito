import type { IServerTransport } from '../servers/transport/ServerTransport';
import { runGit } from './runGit';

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
