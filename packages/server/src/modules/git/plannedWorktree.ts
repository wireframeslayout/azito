import { hostPathFor } from '@azito/shared';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { WorktreeEntry } from './parseWorktreePorcelain';
import { combinedOutput, runGit } from './runGit';

/** `absent`: nothing is there, so it can be made. `usable`: the worktree that was to be made is there. */
export type PlannedPlace = 'absent' | 'usable';

export interface PlannedWorktree {
  /** The repository's working directory, resolved on the host. */
  dir: string;
  path: string;
  branch: string;
  entries: readonly WorktreeEntry[];
}

/** The repository a directory belongs to, or null when git cannot say. */
async function commonDir(transport: IServerTransport, dir: string): Promise<string | null> {
  const result = await runGit(transport, dir, ['rev-parse', '--git-common-dir']);
  if (result.exitCode !== 0) return null;
  const files = transport.files();
  const api = hostPathFor(files.platform);
  const found = result.stdout.trim();
  return files.realpath(api.isAbsolute(found) ? found : api.join(dir, found));
}

/** A finished worktree of this repository on the branch. git keeps one it is still making locked. */
async function isUsable(transport: IServerTransport, { dir, path, branch }: PlannedWorktree, entry: WorktreeEntry): Promise<boolean> {
  if (entry.locked || entry.branch !== branch) return false;
  const top = await runGit(transport, path, ['rev-parse', '--show-prefix']);
  if (top.exitCode !== 0 || top.stdout.trim() !== '') return false;
  const own = await commonDir(transport, path);
  return own !== null && own === await commonDir(transport, dir);
}

/** The worktree of the branch that was being made, before a file was written into it. */
async function isEmptyWorktree(transport: IServerTransport, planned: PlannedWorktree, entry: WorktreeEntry): Promise<boolean> {
  if (entry.branch !== planned.branch) return false;
  const items = await transport.files().list(planned.path);
  if (items.length === 0) return true;
  if (items.length > 1 || items[0].name !== '.git') return false;
  return pointsHere(transport, planned, hostPathFor(transport.files().platform).join(planned.path, '.git'));
}

async function prune(transport: IServerTransport, dir: string): Promise<void> {
  const result = await runGit(transport, dir, ['worktree', 'prune']);
  if (result.exitCode !== 0) throw new Error(`git worktree prune failed: ${combinedOutput(result).trim()}`);
}

/** Whether the `.git` in the folder is the pointer git writes for a worktree of this repository, and not a repository of its own. */
async function pointsHere(transport: IServerTransport, { dir }: PlannedWorktree, pointer: string): Promise<boolean> {
  const files = transport.files();
  const api = hostPathFor(files.platform);
  if ((await files.stat(pointer, { followLinks: false }))?.kind !== 'file') return false;
  const target = /^gitdir: (.+?)\r?\n?$/.exec((await files.read(pointer, { maxBytes: 65_536 })).data.toString('utf8'))?.[1];
  const own = await commonDir(transport, dir);
  if (!target || own === null || !api.isAbsolute(target)) return false;
  const kept = await files.realpath(api.dirname(target)).catch(() => null);
  return kept !== null && api.samePath(kept, api.join(own, 'worktrees'));
}

/** Only for a registered folder that holds nothing but git's own pointer. */
async function discardEmpty(transport: IServerTransport, { dir, path }: PlannedWorktree, locked: boolean): Promise<void> {
  const files = transport.files();
  if (locked) await runGit(transport, dir, ['worktree', 'unlock', path]);
  const pointer = hostPathFor(files.platform).join(path, '.git');
  if (await files.stat(pointer) !== null) await files.remove(pointer);
  // Looked at again right before: the removal takes whatever is inside.
  if ((await files.list(path)).length > 0) throw new Error(`${path} is being written to`);
  await files.remove(path);
  await prune(transport, dir);
}

/**
 * What to do where a worktree was about to be made when the hub stopped. Nothing that holds a file is removed or changed:
 * what cannot be told to be that worktree is refused, with the reason.
 */
export async function takeUpPlannedPlace(transport: IServerTransport, planned: PlannedWorktree): Promise<PlannedPlace> {
  const { dir, path, branch } = planned;
  const files = transport.files();
  const api = hostPathFor(files.platform);
  const entry = planned.entries.find((candidate) => api.samePath(candidate.path, path));
  const found = await files.stat(path, { followLinks: false });
  if (found === null) {
    if (entry?.locked) throw new Error(`${path} is not there and git keeps it locked`);
    if (entry) await prune(transport, dir);
    return 'absent';
  }
  if (found.kind !== 'directory') throw new Error(`${path} is not a folder`);
  if (entry && await isUsable(transport, planned, entry)) return 'usable';
  if (entry && await isEmptyWorktree(transport, planned, entry)) {
    await discardEmpty(transport, planned, entry.locked);
    return 'absent';
  }
  throw new Error(`${path} holds something other than the finished worktree of branch ${branch}: look into it, move or remove it, and try again`);
}
