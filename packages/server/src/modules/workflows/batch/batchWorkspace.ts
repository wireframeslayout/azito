import type { RunRef } from '../../runs/Run';
import { combinedOutput, runGit } from '../../git/runGit';
import type { IServerRepository } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { RunTarget } from '../snapshot/RunSnapshotContent';
import type { StepWorkspace } from '../steps/runtime/StepWorkspace';

/** What the coordinator reads and prepares on the parent's server. */
export interface BatchWorkspace {
  /** The parent run's worktree (made when it is not there yet), with the commit its work branch is at. */
  head(run: RunRef, target: RunTarget): Promise<{ branch: string; commit: string }>;
  folderExists(serverName: string, path: string): Promise<boolean>;
  uncommittedFiles(serverName: string, path: string): Promise<number>;
}

export function createBatchWorkspace(
  workspace: Pick<StepWorkspace, 'ensureWorktree'>,
  serverRepo: Pick<IServerRepository, 'findByName'>,
  transportFactory: TransportFactory,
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
  return {
    async head(run, target) {
      const { server, path, branch } = await workspace.ensureWorktree(run, target);
      return { branch, commit: (await git(server.name, path, ['rev-parse', '--verify', 'HEAD'])).trim() };
    },
    folderExists: async (serverName, path) => await transportOf(serverName).files().stat(path) !== null,
    uncommittedFiles: async (serverName, path) => (
      (await git(serverName, path, ['status', '--porcelain', '--untracked-files=all'])).split('\n').filter((line) => line !== '').length
    ),
  };
}
