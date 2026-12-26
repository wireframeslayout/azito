import { hostPathFor } from '@azito/shared';
import { runGit } from '../git/runGit';
import type { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { StartLocationPolicy } from './StartLocationPolicy';

export interface StartFolder {
  cwd: string;
  branch: string | null;
  /** The registered project folder itself. */
  isProjectFolder: boolean;
}

export interface StartFoldersDeps {
  locations: StartLocationPolicy;
  transportFactory: TransportFactory;
  worktreeServiceFactory: WorktreeServiceFactory;
  assertServerReady(serverName: string): Promise<void>;
}

/**
 * The folders a conversation may start in, for the screen to offer: the registered folder and the same place in each git worktree
 * of its repository (a registration may be a part of the repository). Whether a place is allowed is the policy's to say; each
 * candidate is asked there, so what is offered is what is accepted.
 */
export class StartFolders {
  constructor(private readonly deps: StartFoldersDeps) {}

  async list(projectId: number, serverName: string): Promise<StartFolder[]> {
    // First: a server that is out of reach would otherwise be told as a folder that cannot be opened.
    await this.deps.assertServerReady(serverName);
    const { server, root } = await this.deps.locations.resolve(projectId, serverName, null);
    const transport = this.deps.transportFactory.getTransport(server);
    const worktrees = await this.deps.worktreeServiceFactory.create(transport).list(root);
    const prefix = worktrees.length === 0 ? null : await runGit(transport, root, ['rev-parse', '--show-prefix']);
    if (prefix === null || prefix.exitCode !== 0) return [{ cwd: root, branch: null, isProjectFolder: true }];
    const part = prefix.stdout.replace(/\r?\n$/, '');
    const api = hostPathFor(transport.files().platform);

    const folders: StartFolder[] = [];
    for (const worktree of worktrees) {
      const candidate = part === '' ? worktree.path : api.join(worktree.path, part);
      const accepted = await this.deps.locations.resolve(projectId, serverName, candidate).catch(() => null);
      if (!accepted) continue;
      const isProjectFolder = accepted.cwd === root;
      folders.push({ cwd: accepted.cwd, branch: worktree.branch, isProjectFolder });
    }
    if (!folders.some((folder) => folder.isProjectFolder)) folders.push({ cwd: root, branch: null, isProjectFolder: true });
    return folders.sort((a, b) => Number(b.isProjectFolder) - Number(a.isProjectFolder));
  }
}
