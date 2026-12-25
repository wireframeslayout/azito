import { assertPathContained } from '../git/PathContainment';
import type { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import { SessionError } from './Session';

export interface StartLocation {
  server: ServerConfig;
  /** The registered project folder, resolved on its host. Trust is asked for it. */
  root: string;
  /** Where to start, resolved on its host: this, not what was asked, is used. */
  cwd: string;
}

export interface StartLocationDeps {
  serverRepo: IServerRepository;
  projectServerRepo: IProjectServerRepository;
  transportFactory: TransportFactory;
  worktreeServiceFactory: WorktreeServiceFactory;
}

/**
 * A conversation runs without permission prompts by default, so it starts only in a registered project folder or one of
 * its git worktrees. Unlike the file APIs, a project with no folder is refused: there is nothing to check against.
 */
export class StartLocationPolicy {
  constructor(private readonly deps: StartLocationDeps) {}

  async resolve(projectId: number, serverName: string, requested: string | null): Promise<StartLocation> {
    const server = this.server(serverName);
    const folder = this.deps.projectServerRepo.find(projectId, server.name)?.workingDirectory;
    if (!folder) throw new SessionError(409, 'no_project_folder', `The project has no folder registered on ${server.name}`);
    const transport = this.deps.transportFactory.getTransport(server);
    const files = transport.files();
    let root: string;
    try {
      root = await files.realpath(folder);
    } catch (err) {
      throw new SessionError(409, 'folder_unavailable', `The project folder cannot be opened: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (requested === null) return { server, root, cwd: root };
    const worktrees = await this.deps.worktreeServiceFactory.create(transport).list(root);
    for (const allowedRoot of [root, ...worktrees.map((w) => w.path)]) {
      const cwd = await assertPathContained(files, { target: requested, allowedRoot }, 'The folder').catch(() => null);
      // A worktree git still lists but that is gone resolves to nothing; the next one is tried.
      if (cwd !== null) return { server, root, cwd };
    }
    throw new SessionError(409, 'outside_project', 'A conversation starts only in the project folder or one of its git worktrees');
  }

  private server(name: string): ServerConfig {
    const server = this.deps.serverRepo.findByName(name);
    if (!server) throw new SessionError(404, 'server_not_found', `Server not found: ${name}`);
    if (server.isolationIntent) throw new SessionError(409, 'isolated_server', 'Chat is not available on an isolated server');
    if (server.type !== 'local') throw new SessionError(409, 'unsupported_server', "Chat runs on the hub's own machine for now");
    return server;
  }
}
