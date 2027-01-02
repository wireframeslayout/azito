import { hostPathFor } from '@azito/shared';
import type { RunRef } from '../../runs/Run';
import { parsePorcelainStatus } from '../../git/porcelainStatus';
import { combinedOutput, runGit } from '../../git/runGit';
import type { IServerRepository } from '../../servers/Server';
import type { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { RunTarget } from '../snapshot/RunSnapshotContent';
import { heldBranch } from '../start/checkWorkspace';
import type { StepWorkspace } from '../steps/runtime/StepWorkspace';

/** A branch in the way of a new worktree's run: where it is, and a free name the start does not take for an attempt's. */
export interface HeldBranch {
  branch: string;
  repository: string;
  /** Null where no free name was found: the person names it. */
  renameTo: string | null;
}

/** What the coordinator reads and prepares on the parent's server. */
export interface BatchWorkspace {
  /** The parent run's worktree (made when it is not there yet), with the commit its work branch is at. */
  head(run: RunRef, target: RunTarget): Promise<{ branch: string; commit: string }>;
  /** Whether `commit` is in the history of `of`, in the parent run's worktree. Rejects when that cannot be read. */
  contains(run: RunRef, target: RunTarget, commit: string, of: string): Promise<boolean>;
  /** What a worktree is at. */
  state(serverName: string, path: string): Promise<{ branch: string; head: string; uncommittedFiles: number; untracked: string[] }>;
  folderExists(serverName: string, path: string): Promise<boolean>;
  /** The folder a new worktree of the thread would take, when something is there already; else null. */
  takenPlace(target: RunTarget, threadId: number): Promise<string | null>;
  uncommittedFiles(serverName: string, path: string): Promise<number>;
  /** Takes the registration of the thread's worktree off git's list where its folder is gone; branches are not touched. */
  forgetGoneWorktree(target: RunTarget, threadId: number): Promise<void>;
  /** The branch of an earlier run of the thread that a new worktree's run would be refused for, and where it is. */
  heldBranch(target: RunTarget, threadId: number, baseBranch: string): Promise<HeldBranch | null>;
}

/** How many numbered names are tried before the person is left to name it. */
const RENAME_TRIES = 50;

/**
 * `saved-<branch>` in one level, numbered while it is taken; null when none of the tries is free. One level, so that no
 * branch named as a folder of it can stand in the way: only a branch of that name, or one under it, does.
 */
export function freeBranchName(branch: string, taken: readonly string[]): string | null {
  const base = `saved-${branch.replace(/^task\//, '').replaceAll('/', '-')}`;
  const clashes = (name: string): boolean => taken.some((other) => other === name || other.startsWith(`${name}/`));
  for (let number = 1; number <= RENAME_TRIES; number += 1) {
    const name = number === 1 ? base : `${base}-${number}`;
    if (!clashes(name)) return name;
  }
  return null;
}

export function createBatchWorkspace(
  workspace: Pick<StepWorkspace, 'ensureWorktree'>,
  serverRepo: Pick<IServerRepository, 'findByName'>,
  transportFactory: TransportFactory,
  worktreeServiceFactory: WorktreeServiceFactory,
): BatchWorkspace {
  const transportOf = (serverName: string) => {
    const server = serverRepo.findByName(serverName);
    if (!server) throw new Error(`server_unsupported: server "${serverName}" is not registered`);
    return transportFactory.getTransport(server);
  };
  const git = async (serverName: string, path: string, args: string[]): Promise<string> => {
    const result = await runGit(transportOf(serverName), path, args);
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${combinedOutput(result)}`);
    return result.stdout;
  };
  const headOf = async (serverName: string, path: string): Promise<string> => (await git(serverName, path, ['rev-parse', '--verify', 'HEAD'])).trim();
  const status = async (serverName: string, path: string) => (
    parsePorcelainStatus(await git(serverName, path, ['status', '--porcelain', '-z', '--untracked-files=all']))
  );
  const uncommittedFiles = async (serverName: string, path: string): Promise<number> => (await status(serverName, path)).length;
  /** `HEAD`, which no branch can be named, when none is checked out. */
  const branchOf = async (serverName: string, path: string): Promise<string> => {
    const result = await runGit(transportOf(serverName), path, ['symbolic-ref', '--quiet', 'HEAD']);
    if (result.exitCode === 1) return 'HEAD';
    if (result.exitCode !== 0) throw new Error(`git symbolic-ref failed: ${combinedOutput(result)}`);
    // The full name: the short one of a branch that shares its name with a tag is `heads/<name>`.
    return result.stdout.trim().replace(/^refs\/heads\//, '');
  };
  const placeOf = async (target: RunTarget, threadId: number) => {
    const transport = transportOf(target.server.name!);
    const dir = target.task.workingDirectory || target.server.workingDirectory!;
    const worktrees = worktreeServiceFactory.create(transport);
    return { transport, dir, worktrees, path: await worktrees.plannedPath(dir, threadId) };
  };
  return {
    async head(run, target) {
      const { server, path, branch } = await workspace.ensureWorktree(run, target);
      return { branch, commit: await headOf(server.name, path) };
    },
    async contains(run, target, commit, of) {
      const { server, path } = await workspace.ensureWorktree(run, target);
      const result = await runGit(transportOf(server.name), path, ['merge-base', '--is-ancestor', commit, of]);
      if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(`git merge-base failed: ${combinedOutput(result)}`);
      return result.exitCode === 0;
    },
    async state(serverName, path) {
      const branch = await branchOf(serverName, path);
      const head = await headOf(serverName, path);
      const entries = await status(serverName, path);
      const untracked = entries.filter((entry) => entry.untracked).map((entry) => entry.path);
      return { branch, head, uncommittedFiles: entries.length, untracked };
    },
    folderExists: async (serverName, path) => await transportOf(serverName).files().stat(path) !== null,
    async takenPlace(target, threadId) {
      const { transport, path } = await placeOf(target, threadId);
      return await transport.files().stat(path) === null ? null : path;
    },
    async forgetGoneWorktree(target, threadId) {
      const { transport, dir, worktrees, path } = await placeOf(target, threadId);
      if (await transport.files().stat(path) !== null) return;
      const api = hostPathFor(transport.files().platform);
      // One a person has locked is theirs to keep: the start then says the place is taken.
      if (!(await worktrees.list(dir)).some((entry) => !entry.locked && api.samePath(entry.path, path))) return;
      const removed = await runGit(transport, dir, ['worktree', 'remove', path]);
      if (removed.exitCode !== 0) throw new Error(`git worktree remove failed: ${combinedOutput(removed)}`);
    },
    async heldBranch(target, threadId, baseBranch) {
      const { transport, dir } = await placeOf(target, threadId);
      const branch = await heldBranch(transport, dir, threadId, baseBranch);
      if (branch === null) return null;
      const listed = await runGit(transport, dir, ['for-each-ref', '--format=%(refname)', 'refs/heads']);
      if (listed.exitCode !== 0) throw new Error(`git for-each-ref failed: ${combinedOutput(listed)}`);
      const taken = listed.stdout.split('\n').map((line) => line.trim().replace(/^refs\/heads\//, '')).filter((line) => line !== '');
      return { branch, repository: dir, renameTo: freeBranchName(branch, taken) };
    },
    uncommittedFiles,
  };
}
