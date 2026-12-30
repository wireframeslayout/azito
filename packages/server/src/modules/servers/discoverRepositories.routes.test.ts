import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import serversRoutes from './routes';
import type { ServersRouteOptions } from './routes';
import type { IServerRepository, ServerConfig } from './Server';
import { KeyedMutex } from '../../shared/keyedMutex';
import { mapAppError } from '../../app/mapAppError';
import { GitNotFoundError } from '../../shared/exec/commandSpec';

const NOT_FOUND_REASON = 'Git for Windows (git.exe) was not found on this host. Install it with "winget install --id Git.Git -e".';

// GET /api/servers/:name/discover-repositories — the project-independent
// repository scan the create-project wizard calls before any project or
// project_servers row exists (Issue: project creation wizard). Shares
// RepoDiscoveryService.discover()/toDiscoveryResponse() with the
// project-scoped endpoint (projects/discoverRepositories.routes.test.ts
// covers the credential-stripping behavior of that shared shaping); this
// file focuses on what's specific to the project-independent route: path
// validation, path-status (`exists`/`isGitRepository`), and the 502 vs.
// "found nothing" distinction.

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    name: 'local',
    type: 'local',
    host: null,
    agentPort: null,
    agentToken: null,
    agentVersion: null,
    sshHost: null,
    hostProfile: null, sshHostFingerprint: null,
    isolationIntent: false,
    isolationVerifiedAt: null,
    isolationReport: null,
    isolationCleanupReport: null, maxChats: 8,
    defaultMux: 'tmux' as const, muxRuntime: 'system',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeOpts(overrides: Partial<ServersRouteOptions> = {}): ServersRouteOptions {
  const serverRepo: IServerRepository = {
    findAll: vi.fn(() => []),
    findByName: vi.fn(() => makeServer()),
    create: vi.fn(),
    update: vi.fn(),
    updateAgentVersion: vi.fn(), updateHostProfile: vi.fn(),
    updateFingerprint: vi.fn(),
    clearFingerprint: vi.fn(),
    updateIsolationIntent: vi.fn(),
    findMetaByNames: vi.fn(() => []),
    updateIsolationReport: vi.fn(),
    updateIsolationCleanupReport: vi.fn(),
    updateIsolationVerification: vi.fn(),
    updateIsolationFailure: vi.fn(),
    delete: vi.fn(),
    setMaxChats: vi.fn(),
  };
  return {
    serverRepo,
    hasStepRunsAtWork: () => false,
    serverAliasRepo: { resolve: (name: string) => name, findAll: () => [] },
    agentHostRecorder: { recordIfUnknown: vi.fn(async () => null), record: vi.fn(async () => null), forget: vi.fn() } as unknown as ServersRouteOptions['agentHostRecorder'],
    misaoDaemonStatus: vi.fn(async () => ({ installed: false })),
    tmux: { listSessionsForSecurityGate: vi.fn(async () => []) } as unknown as ServersRouteOptions['tmux'],
    transportFactory: { invalidate: vi.fn(), hostProfileFor: (s: ServerConfig) => s.hostProfile } as unknown as ServersRouteOptions['transportFactory'],
    windowRepo: { findByServer: vi.fn(() => []) } as unknown as ServersRouteOptions['windowRepo'],
    webhookToken: 'wh',
    uiToken: 'ui',
    harnessPrefix: '',
    serverIsolationMutex: new KeyedMutex(),
    harnessHash: 'testhash',
    harnessUpdater: { getLastResult: vi.fn() } as unknown as ServersRouteOptions['harnessUpdater'],
    scopedAuthEnabled: true,
    muxDriverRegistry: { resolve: vi.fn(() => ({ caps: { changeEvents: true, agentState: false, independentClients: true, copyMode: true } })), has: vi.fn(() => true), register: vi.fn() } as unknown as ServersRouteOptions['muxDriverRegistry'],
    repoDiscovery: {
      checkPathStatus: vi.fn(async () => ({ exists: true, isGitRepository: false })),
      discover: vi.fn(async () => []),
    } as unknown as ServersRouteOptions['repoDiscovery'],
    ...overrides,
  };
}

async function buildApp(opts: ServersRouteOptions) {
  const app = Fastify();
  await app.register(serversRoutes, opts);
  return app;
}

describe('GET /api/servers/:name/discover-repositories', () => {
  it('rejects a missing path with 400', async () => {
    const app = await buildApp(makeOpts());
    const res = await app.inject({ method: 'GET', url: '/api/servers/local/discover-repositories' });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a relative path with 400', async () => {
    const app = await buildApp(makeOpts());
    const res = await app.inject({ method: 'GET', url: '/api/servers/local/discover-repositories?path=relative/dir' });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a home-relative path, a NUL byte and a Windows path on a Linux host with 400', async () => {
    const opts = makeOpts();
    const app = await buildApp(opts);
    for (const path of ['~/work', '/work\u0000x', 'C:\\Users\\x']) {
      const res = await app.inject({ method: 'GET', url: `/api/servers/local/discover-repositories?path=${encodeURIComponent(path)}` });
      expect(res.statusCode, path).toBe(400);
    }
    expect(opts.repoDiscovery!.checkPathStatus).not.toHaveBeenCalled();
  });

  it('returns 404 when the server does not exist', async () => {
    const opts = makeOpts();
    (opts.serverRepo.findByName as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
    const app = await buildApp(opts);
    const res = await app.inject({ method: 'GET', url: '/api/servers/ghost/discover-repositories?path=/work' });
    expect(res.statusCode).toBe(404);
  });

  it('returns exists:false without erroring when the path does not exist yet', async () => {
    const opts = makeOpts({
      repoDiscovery: {
        checkPathStatus: vi.fn(async () => ({ exists: false, isGitRepository: false })),
        discover: vi.fn(async () => {
          throw new Error('discover() must not be called for a non-existent path');
        }),
      } as unknown as ServersRouteOptions['repoDiscovery'],
    });
    const app = await buildApp(opts);

    const res = await app.inject({ method: 'GET', url: '/api/servers/local/discover-repositories?path=/does/not/exist' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ exists: false, isGitRepository: false, repositories: [] });
  });

  it('returns 502 when the path status check fails (transport failure, not "found nothing")', async () => {
    const opts = makeOpts({
      repoDiscovery: {
        checkPathStatus: vi.fn(async () => {
          throw new Error('boom');
        }),
        discover: vi.fn(async () => []),
      } as unknown as ServersRouteOptions['repoDiscovery'],
    });
    const app = await buildApp(opts);

    const res = await app.inject({ method: 'GET', url: '/api/servers/local/discover-repositories?path=/work' });

    expect(res.statusCode).toBe(502);
  });

  it('returns 502 when the scan itself fails after the path is confirmed to exist', async () => {
    const opts = makeOpts({
      repoDiscovery: {
        checkPathStatus: vi.fn(async () => ({ exists: true, isGitRepository: false })),
        discover: vi.fn(async () => {
          throw new Error('scan failed');
        }),
      } as unknown as ServersRouteOptions['repoDiscovery'],
    });
    const app = await buildApp(opts);

    const res = await app.inject({ method: 'GET', url: '/api/servers/local/discover-repositories?path=/work' });

    expect(res.statusCode).toBe(502);
  });

  it('reports isGitRepository:true and the repositories found under an existing git root', async () => {
    const opts = makeOpts({
      repoDiscovery: {
        checkPathStatus: vi.fn(async () => ({ exists: true, isGitRepository: true })),
        discover: vi.fn(async () => [
          {
            relativePath: '.',
            absolutePath: '/work/repo',
            remotes: [
              {
                name: 'origin',
                url: 'git@github.com:acme/widgets.git',
                parsed: { provider: 'github' as const, owner: 'acme', repoName: 'widgets', host: 'github.com' },
              },
            ],
          },
        ]),
      } as unknown as ServersRouteOptions['repoDiscovery'],
    });
    const app = await buildApp(opts);

    const res = await app.inject({ method: 'GET', url: '/api/servers/local/discover-repositories?path=/work/repo' });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.exists).toBe(true);
    expect(body.isGitRepository).toBe(true);
    expect(body.repositories).toHaveLength(1);
    // alreadyRegistered is always false here: no project exists yet at this
    // point in the wizard for anything to already be registered against.
    expect(body.repositories[0].remotes[0].alreadyRegistered).toBe(false);
  });

  it('returns 501 when repoDiscovery is not wired', async () => {
    const opts = makeOpts({ repoDiscovery: undefined });
    const app = await buildApp(opts);

    const res = await app.inject({ method: 'GET', url: '/api/servers/local/discover-repositories?path=/work' });

    expect(res.statusCode).toBe(501);
  });
});

describe('GET discover-repositories on a Windows server without Git for Windows', () => {
  it('answers 501 git_not_found with the reason, not a failed scan', async () => {
    const checkPathStatus = vi.fn(async () => ({ exists: true, isGitRepository: false }));
    const discover = vi.fn(async () => { throw new GitNotFoundError(NOT_FOUND_REASON); });
    const opts = makeOpts({ repoDiscovery: { checkPathStatus, discover } as unknown as ServersRouteOptions['repoDiscovery'] });
    (opts.serverRepo.findByName as ReturnType<typeof vi.fn>).mockReturnValue(makeServer({ type: 'agent', hostProfile: { platform: 'win32', arch: 'x64' } }));
    const app = Fastify();
    const defaultHandler = app.errorHandler;
    app.setErrorHandler((err, request, reply) => {
      const mapped = mapAppError(err);
      if (mapped) return reply.status(mapped.status).send(mapped.body);
      return defaultHandler.call(app, err, request, reply);
    });
    await app.register(serversRoutes, opts);

    const res = await app.inject({ method: 'GET', url: '/api/servers/win/discover-repositories?path=C:%5Cwork' });

    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({ code: 'git_not_found', error: NOT_FOUND_REASON });
    expect(discover).toHaveBeenCalled();
  });
});
