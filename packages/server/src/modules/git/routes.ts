import type { FastifyPluginCallback } from 'fastify';
import { hostPathFor } from '@azito/shared';
import { parseTaskResourceName } from '../../shared/resourceNames';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ITaskRepository } from '../tasks/Task';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { IProjectRepository } from '../projects/Project';
import { GitDiffService, SAFE_BRANCH, SAFE_HASH, type DiffScope } from './GitDiffService';
import type { WorktreeServiceFactory } from './WorktreeServiceFactory';
import type { GitProviderService } from './providers/GitProviderService';
import type { ProviderFilter } from './RepositoryCandidateService';
import { RepositoryCandidateService } from './RepositoryCandidateService';
import { runGit } from './runGit';
import { platformOfProfile } from '../../shared/os/hostProfile';
import { GitNotFoundError } from '../../shared/exec/commandSpec';
import { assertGitPathArg } from './assertSafeGitArgs';
import { taskIdOfWorktreePath } from './gitPath';
import type { HostPlatform } from '../../shared/os/hostEnv';

const VALID_SCOPES = new Set<string>(['uncommitted', 'base', 'commit']);
/**
 * Whether a task-named folder can be this task's. A folder of this version's form is. One of the older form (`task-<id>`) is
 * only when the task recorded that name: an older version may have made it for its own task of the same number.
 */
function isNamedBy(platform: HostPlatform, recorded: string | null | undefined, folder: string): boolean {
  const api = hostPathFor(platform);
  const name = api.basename(api.normalize(folder));
  if (parseTaskResourceName(name)?.legacy !== true) return true;
  return !!recorded && api.basename(api.normalize(recorded)) === name;
}

const VALID_PROVIDER_FILTERS = new Set<string>(['github', 'gitlab', 'all']);

export interface GitRouteOptions {
  serverRepo: IServerRepository;
  transportFactory: TransportFactory;
  taskRepo?: ITaskRepository;
  projectServerRepo?: IProjectServerRepository;
  worktreeServiceFactory?: WorktreeServiceFactory;
  projectRepo?: IProjectRepository;
  gitProvider?: GitProviderService;
}

const gitRoutes: FastifyPluginCallback<GitRouteOptions> = (fastify, opts, done) => {
  const { serverRepo, transportFactory, projectRepo, gitProvider } = opts;
  const hostPlatformOf = (srv: ServerConfig): HostPlatform => platformOfProfile(transportFactory.hostProfileFor(srv));
  const isInvalidPath = (srv: ServerConfig, dirPath: string): boolean => {
    const platform = hostPlatformOf(srv);
    try {
      assertGitPathArg(platform, dirPath, 'path');
      return false;
    } catch {
      return true;
    }
  };
  const gitDiffService = new GitDiffService(transportFactory);
  const repositoryCandidateService =
    projectRepo && gitProvider ? new RepositoryCandidateService(projectRepo, gitProvider) : null;

  // ── GET /api/servers/:name/git/commits ──
  fastify.get<{ Params: { name: string }; Querystring: { path?: string; base?: string } }>(
    '/api/servers/:name/git/commits',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const dirPath = (request.query.path || '').trim();
      if (!dirPath) return reply.status(400).send({ error: 'path query parameter required' });
      if (isInvalidPath(srv, dirPath)) return reply.status(400).send({ error: 'Invalid path' });

      const base = (request.query.base || '').trim();
      if (base && !SAFE_BRANCH.test(base)) return reply.status(400).send({ error: 'Invalid base branch' });

      try {
        return await gitDiffService.getCommits(srv, dirPath, base || undefined);
      } catch (e) {
        // Git for Windows missing is a reason of its own (mapAppError -> 501 git_not_found), not a failed read.
        if (e instanceof GitNotFoundError) throw e;
        return reply.status(500).send({ error: e instanceof Error ? e.message : 'Failed to get commits' });
      }
    },
  );

  // ── GET /api/servers/:name/git/diff ──
  fastify.get<{ Params: { name: string }; Querystring: { path?: string; base?: string; commit?: string; scope?: string; includeUncommitted?: string } }>(
    '/api/servers/:name/git/diff',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const dirPath = (request.query.path || '').trim();
      if (!dirPath) return reply.status(400).send({ error: 'path query parameter required' });
      if (isInvalidPath(srv, dirPath)) return reply.status(400).send({ error: 'Invalid path' });

      const base = (request.query.base || '').trim();
      if (base && !SAFE_BRANCH.test(base)) return reply.status(400).send({ error: 'Invalid base branch' });

      const commit = (request.query.commit || '').trim();
      if (commit && !SAFE_HASH.test(commit)) return reply.status(400).send({ error: 'Invalid commit hash' });

      const scopeRaw = (request.query.scope || '').trim();
      if (scopeRaw && !VALID_SCOPES.has(scopeRaw)) return reply.status(400).send({ error: 'Invalid scope' });
      const scope = scopeRaw as DiffScope | undefined;

      const includeUncommittedRaw = (request.query.includeUncommitted || '').trim();
      const includeUncommitted = includeUncommittedRaw === '' ? undefined : includeUncommittedRaw !== 'false';

      try {
        return await gitDiffService.getDiff(srv, dirPath, base, commit || undefined, {
          scope: scope || undefined,
          includeUncommitted,
        });
      } catch (e) {
        if (e instanceof GitNotFoundError) throw e;
        return reply.status(500).send({ error: e instanceof Error ? e.message : 'Failed to get diff' });
      }
    },
  );

  // ── GET /api/servers/:name/git/worktrees ──
  fastify.get<{ Params: { name: string }; Querystring: { project_id?: string } }>(
    '/api/servers/:name/git/worktrees',
    async (request, reply) => {
      const { worktreeServiceFactory: wsf, taskRepo, projectServerRepo } = opts;
      if (!wsf || !taskRepo || !projectServerRepo) {
        return reply.status(501).send({ error: 'Worktree listing not configured' });
      }

      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const projectId = request.query.project_id ? parseInt(request.query.project_id, 10) : NaN;
      if (isNaN(projectId)) return reply.status(400).send({ error: 'project_id query parameter required' });

      const projectServer = projectServerRepo.find(projectId, request.params.name);
      const workingDir = projectServer?.workingDirectory;
      if (!workingDir) return reply.status(400).send({ error: 'No working directory configured for this project server' });

      try {
        const transport = transportFactory.getTransport(srv);
        const platform = hostPlatformOf(srv);
        const worktreeService = wsf.create(transport);
        const entries = await worktreeService.list(workingDir);

        const changedCounts = await Promise.all(
          entries.map(async (entry) => {
            try {
              const r = await runGit(transport, undefined, ['-C', entry.path, 'status', '--porcelain'], { timeoutMs: 10000 });
              if (r.exitCode !== 0) return null;
              const lines = r.stdout.trim();
              return lines === '' ? 0 : lines.split('\n').length;
            } catch {
              return null;
            }
          }),
        );

        const worktrees = entries.map((entry, i) => {
          const taskId = taskIdOfWorktreePath(platform, entry.path);
          const found = taskId !== null ? taskRepo.findById(taskId) : null;
          // The folder name says which task; the project says whose. Only the name of the recorded `worktreePath` is compared:
          // git prints the real path (symlinks resolved, the host's case), which the stored string need not equal.
          const task = found && found.projectId === projectId && isNamedBy(platform, found.worktreePath, entry.path) ? found : null;
          return {
            path: entry.path,
            branch: entry.branch,
            head: entry.head,
            isMain: entry.isMain,
            locked: entry.locked,
            taskId: task?.id ?? null,
            taskTitle: task?.title ?? null,
            taskStatus: task?.status ?? null,
            orphaned: taskId !== null && found == null,
            changedCount: changedCounts[i],
          };
        });

        return { worktrees };
      } catch (error) {
        if (error instanceof GitNotFoundError) throw error;
        return reply.status(500).send({ error: error instanceof Error ? error.message : 'Failed to list worktrees' });
      }
    },
  );

  // ── GET /api/repository-candidates ──
  // プロジェクト非依存（プロジェクト作成ウィザードがプロジェクト作成前に呼ぶ）。
  fastify.get<{ Querystring: { q?: string; provider?: string } }>(
    '/api/repository-candidates',
    async (request, reply) => {
      if (!repositoryCandidateService) {
        return reply.status(501).send({ error: 'Repository candidates not configured' });
      }

      const providerRaw = (request.query.provider || 'all').trim();
      if (!VALID_PROVIDER_FILTERS.has(providerRaw)) {
        return reply.status(400).send({ error: 'Invalid provider' });
      }

      try {
        return await repositoryCandidateService.listCandidates({
          q: request.query.q,
          provider: providerRaw as ProviderFilter,
        });
      } catch (e) {
        return reply.status(500).send({ error: e instanceof Error ? e.message : 'Failed to list repository candidates' });
      }
    },
  );

  done();
};

export default gitRoutes;
