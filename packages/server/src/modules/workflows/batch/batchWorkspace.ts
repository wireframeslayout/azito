import type { RunRef } from '../../runs/Run';
import { combinedOutput, runGit } from '../../git/runGit';
import type { IServerRepository } from '../../servers/Server';
import type { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { RunTarget } from '../snapshot/RunSnapshotContent';
import type { StepWorkspace } from '../steps/runtime/StepWorkspace';

/** What the coordinator reads and prepares on the parent's server. */
export interface BatchWorkspace {
  /** The parent run's worktree (made when it is not there yet), with the commit its work branch is at. */
  head(run: RunRef, target: RunTarget): Promise<{ branch: string; commit: string }>;
  /** Whether `commit` is in the history of `of`, in the parent run's worktree. Rejects when that cannot be read. */
  contains(run: RunRef, target: RunTarget, commit: string, of: string): Promise<boolean>;
  /** What a worktree is at. */
  state(serverName: string, path: string): Promise<{ branch: string; head: string; uncommittedFiles: number }>;
  folderExists(serverName: string, path: string): Promise<boolean>;
  /** The folder a new worktree of the thread would take, when something is there already; else null. */
  takenPlace(target: RunTarget, threadId: number): Promise<string | null>;
  uncommittedFiles(serverName: string, path: string): Promise<number>;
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
  const uncommittedFiles = async (serverName: string, path: string): Promise<number> => (
    (await git(serverName, path, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter((line) => line !== '').length
  );
  /** `HEAD`, which no branch can be named, when none is checked out. */
  const branchOf = async (serverName: string, path: string): Promise<string> => {
    const result = await runGit(transportOf(serverName), path, ['symbolic-ref', '--quiet', 'HEAD']);
    if (result.exitCode === 1) return 'HEAD';
    if (result.exitCode !== 0) throw new Error(`git symbolic-ref failed: ${combinedOutput(result)}`);
    // The full name: the short one of a branch that shares its name with a tag is `heads/<name>`.
    return result.stdout.trim().replace(/^refs\/heads\//, '');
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
      return {
        branch: await branchOf(serverName, path),
        head: await headOf(serverName, path),
        uncommittedFiles: await uncommittedFiles(serverName, path),
      };
    },
    folderExists: async (serverName, path) => await transportOf(serverName).files().stat(path) !== null,
    async takenPlace(target, threadId) {
      const transport = transportOf(target.server.name!);
      const path = await worktreeServiceFactory.create(transport)
        .plannedPath(target.task.workingDirectory || target.server.workingDirectory!, threadId);
      return await transport.files().stat(path) === null ? null : path;
    },
    uncommittedFiles,
  };
}
