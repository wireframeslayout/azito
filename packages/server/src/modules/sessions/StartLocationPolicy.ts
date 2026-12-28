import { hostPathFor } from '@azito/shared';
import { AgentFileOpOutdatedError } from '../servers/transport/agentFileOpsProtocol';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { assertPathContained } from '../git/PathContainment';
import { runGit } from '../git/runGit';
import { boundedRealpaths } from './boundedRealpaths';
import type { IFileOps } from '../../shared/fs/fileOps';
import type { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import { SessionError } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';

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

/** The user has accepted the project folder: without that, nothing of a conversation is made or started there. */
export function assertTrusted(sessions: Pick<SqliteSessionRepository, 'isTrusted'>, projectId: number, serverName: string, root: string): void {
  if (sessions.isTrusted(projectId, serverName, root)) return;
  throw new SessionError(409, 'trust_required', 'The project folder has not been trusted yet', { path: root });
}

/**
 * A conversation runs without permission prompts by default, so it starts only in a registered project folder or one of
 * its git worktrees. Unlike the file APIs, a project with no folder is refused: there is nothing to check against.
 */
interface WorktreeFolder {
  top: string;
  isMain: boolean;
  /** The registered folder inside this worktree. */
  folder: string;
}

export class StartLocationPolicy {
  constructor(private readonly deps: StartLocationDeps) {}

  /** What the hub's own records say, without asking the host: the server, the folder registered on it and the way to it. */
  registered(projectId: number, serverName: string): { server: ServerConfig; folder: string; transport: IServerTransport } {
    const server = this.server(serverName);
    const folder = this.deps.projectServerRepo.find(projectId, server.name)?.workingDirectory;
    if (!folder) throw new SessionError(409, 'no_project_folder', `The project has no folder registered on ${server.name}`);
    return { server, folder, transport: this.deps.transportFactory.getTransport(server) };
  }

  async resolve(projectId: number, serverName: string, requested: string | null): Promise<StartLocation> {
    const { server, folder, transport } = this.registered(projectId, serverName);
    const files = boundedRealpaths(transport.files());
    let root: string;
    try {
      root = await files.realpath(folder);
    } catch (err) {
      if (err instanceof AgentUnreachableError) throw err;
      if (err instanceof AgentFileOpOutdatedError) throw new SessionError(409, 'agent_outdated', `The agent on ${server.name} is too old for chat: update it`);
      throw new SessionError(409, 'folder_unavailable', `The project folder cannot be opened: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (requested === null) return { server, root, cwd: root };
    const places = await this.sameFolderInWorktrees(transport, files, root);
    const target = await this.folderAsked(files, requested, places);
    for (const allowedRoot of [root, ...places.map((place) => place.folder)]) {
      const cwd = await assertPathContained(files, { target, allowedRoot }, 'The folder').catch(() => null);
      // A worktree git still lists but that is gone resolves to nothing; the next one is tried.
      if (cwd === null) continue;
      // The check asked for each path once, at different moments: what it ends with is looked at again, on its own.
      const [rootNow, cwdNow] = await Promise.all([folder, cwd].map((path) => transport.files().realpath(path).catch(() => null)));
      if (rootNow === root && cwdNow === cwd) return { server, root, cwd };
      break;
    }
    throw new SessionError(409, 'outside_project', 'A conversation starts only in the project folder or the same folder of a git worktree');
  }

  /** Whether `shown` names the folder `resolved` (a path resolved on the host), by a link or a short name too. */
  async isSameFolder(server: ServerConfig, shown: string, resolved: string): Promise<boolean> {
    const files = this.deps.transportFactory.getTransport(server).files();
    return (await files.realpath(shown).catch(() => null)) === resolved;
  }

  /** A linked worktree asked for by its top means the registered folder inside it: a conversation starts there, not above. */
  private async folderAsked(files: Pick<IFileOps, 'platform' | 'realpath'>, requested: string, places: WorktreeFolder[]): Promise<string> {
    const asked = await files.realpath(requested).catch(() => null);
    for (const place of places) {
      if (!place.isMain && asked !== null && (await files.realpath(place.top).catch(() => null)) === asked) return place.folder;
    }
    return requested;
  }

  /**
   * The registered folder as it is in each git worktree of its repository. Not the worktrees themselves: a folder inside a
   * repository (a monorepo package, a folder under a home kept in git) does not open what is around it.
   */
  private async sameFolderInWorktrees(transport: IServerTransport, files: Pick<IFileOps, 'platform' | 'realpath'>, root: string): Promise<WorktreeFolder[]> {
    const worktrees = await this.deps.worktreeServiceFactory.create(transport).list(root);
    if (worktrees.length === 0) return [];
    const result = await runGit(transport, root, ['rev-parse', '--show-prefix']);
    if (result.exitCode !== 0) return []; // where the folder sits in the repository is unknown: only the folder itself
    const prefix = result.stdout.replace(/\r?\n$/, ''); // the line end only: a folder name may begin or end with a space
    const api = hostPathFor(files.platform);
    const places = worktrees.map(({ path: top, isMain }) => ({ top, isMain, folder: prefix === '' ? top : api.join(top, prefix) }));
    // A folder that is a link out of its worktree opens nothing (the registered folder itself is what a person chose).
    const inside = await Promise.all(places.map(({ top, folder }) => (
      assertPathContained(files, { target: folder, allowedRoot: top }, 'The folder').then(() => true, () => false)
    )));
    return places.filter((_, i) => inside[i]);
  }

  private server(name: string): ServerConfig {
    const server = this.deps.serverRepo.findByName(name);
    if (!server) throw new SessionError(404, 'server_not_found', `Server not found: ${name}`);
    if (server.isolationIntent) throw new SessionError(409, 'isolated_server', 'Chat is not available on an isolated server');
    return server;
  }
}
