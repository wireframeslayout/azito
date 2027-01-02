import { pathApiFor } from '../../shared/os/hostPath';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import { keptFor, type KeptReason } from './keptReason';
import { runGit } from './runGit';

/** How many moves of a worktree's HEAD are looked through for a commit nothing else holds. */
const MAX_HEAD_MOVES = 500;

/**
 * A commit made on no branch, or reset away from one, is found by the worktree's own record of its HEAD alone, which goes
 * with the worktree. Why that keeps it, or null when the record shows no such commit.
 */
export async function commitsOnlyHeadHeld(transport: IServerTransport, worktree: string): Promise<KeptReason | null> {
  const unread = (why: string): KeptReason => keptFor('check_failed', why, 'HEAD reflog');
  const located = await runGit(transport, worktree, ['rev-parse', '--git-path', 'logs/HEAD']);
  if (located.exitCode !== 0) return unread('the record of its HEAD could not be found');
  const files = transport.files();
  // Asked of the file itself: where it is missing or empty, git reads the branch's record in its place without saying so.
  const record = await files.stat(pathApiFor(files.platform).resolve(worktree, located.stdout.replace(/\r?\n$/, '')));
  if (record === null || record.size === 0) return unread('there is no record of where its HEAD has been');
  const log = await runGit(transport, worktree, ['log', '-g', '--no-show-signature', '--format=%H', `--max-count=${MAX_HEAD_MOVES + 1}`, 'HEAD']);
  const moves = log.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  if (log.exitCode !== 0 || moves.length === 0) return unread('the record of its HEAD could not be read');
  if (moves.length > MAX_HEAD_MOVES) return keptFor('has_commits', 'its HEAD moved too often to be looked through', 'HEAD');
  const held = await runGit(transport, worktree, ['rev-list', '--max-count=1', ...new Set(moves), '--not', '--branches', '--tags', '--remotes']);
  if (held.exitCode !== 0) return unread('the commits of its HEAD could not be compared');
  const commit = held.stdout.trim();
  return commit === '' ? null : keptFor('has_commits', `commit ${commit} was made in it and is on no branch`, commit);
}
