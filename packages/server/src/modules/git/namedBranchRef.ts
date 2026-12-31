import type { IServerTransport } from '../servers/transport/ServerTransport';
import { runGit } from './runGit';

/**
 * What a new worktree of a branch named by someone is made from: the branch here, else the one `origin` has. Null when
 * there is neither, and the branch is to be made.
 */
export async function namedBranchRef(transport: IServerTransport, dir: string, branch: string): Promise<string | null> {
  for (const ref of [branch, `origin/${branch}`]) {
    if ((await runGit(transport, dir, ['rev-parse', '--verify', ref])).exitCode === 0) return ref;
  }
  return null;
}
