import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import serversRoutes from './routes';
import type { ServersRouteOptions } from './routes';
import type { IServerRepository, ServerConfig } from './Server';
import { KeyedMutex } from '../../shared/keyedMutex';
import { registerAuthHook } from '../../app/authHook';
import { formatTaskToken } from '../../shared/auth/taskTokenFormat';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    name: 'box', type: 'agent', host: '100.64.0.7', agentPort: 3002, agentToken: 'tok', agentVersion: 'v1', sshHost: null,
    hostProfile: null, sshHostFingerprint: null, isolationIntent: false, isolationVerifiedAt: null, isolationReport: null,
    isolationCleanupReport: null, maxChats: 8, defaultMux: 'tmux', muxRuntime: 'system', createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeOpts(initial: ServerConfig | null = makeServer()) {
  let stored = initial;
  const serverRepo: IServerRepository = {
    findAll: vi.fn(() => (stored ? [stored] : [])),
    findByName: vi.fn(() => stored),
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
    setMaxChats: vi.fn((_name: string, value: number | null) => {
      if (stored) stored = { ...stored, maxChats: value };
    }),
  };
  const driver = { listWorkspacesStrict: vi.fn(async () => []), caps: { changeEvents: true, agentState: false, independentClients: true, copyMode: true } };
  const opts: ServersRouteOptions = {
    serverRepo,
    hasStepRunsAtWork: () => false,
    serverAliasRepo: { resolve: (name: string) => name, findAll: () => [] },
    agentHostRecorder: { recordIfUnknown: vi.fn(async () => null), record: vi.fn(async () => null), forget: vi.fn() } as unknown as ServersRouteOptions['agentHostRecorder'],
    tmux: {} as ServersRouteOptions['tmux'],
    transportFactory: {
      invalidate: vi.fn(),
      hostProfileFor: (server: Pick<ServerConfig, 'hostProfile'>) => server.hostProfile,
    } as unknown as ServersRouteOptions['transportFactory'],
    windowRepo: { findByServer: vi.fn(() => []) } as unknown as ServersRouteOptions['windowRepo'],
    webhookToken: 'wh',
    uiToken: 'ui',
    harnessPrefix: '',
    harnessHash: 'testhash',
    harnessUpdater: { getLastResult: vi.fn() } as unknown as ServersRouteOptions['harnessUpdater'],
    serverIsolationMutex: new KeyedMutex(),
    scopedAuthEnabled: true,
    muxDriverRegistry: {
      resolve: vi.fn(() => driver), resolveKind: vi.fn(() => driver), downKinds: vi.fn(() => []), has: vi.fn(() => true), register: vi.fn(),
    } as unknown as ServersRouteOptions['muxDriverRegistry'],
    misaoDaemonStatus: vi.fn(async () => ({ installed: false })),
  };
  return opts;
}

async function buildApp(opts: ServersRouteOptions) {
  const app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = OPERATOR_PRINCIPAL; });
  await app.register(serversRoutes, opts);
  return app;
}

async function put(opts: ServersRouteOptions, payload: unknown, name = 'box') {
  const app = await buildApp(opts);
  try {
    return await app.inject({ method: 'PUT', url: `/api/servers/${name}/max-chats`, payload: payload as Record<string, unknown> });
  } finally {
    await app.close();
  }
}

describe('PUT /api/servers/:name/max-chats', () => {
  it.each([1, 64, null])('stores %j and the server detail reads it back', async (value) => {
    const opts = makeOpts();
    const res = await put(opts, { maxChats: value });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(opts.serverRepo.setMaxChats).toHaveBeenCalledWith('box', value);

    const app = await buildApp(opts);
    const detail = await app.inject({ method: 'GET', url: '/api/servers/box' });
    await app.close();
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ maxChats: value });
  });

  it.each([0, 65, 1.5, -1, '3'])('refuses %j with 400 invalid_request and changes nothing', async (value) => {
    const opts = makeOpts();
    const res = await put(opts, { maxChats: value });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'invalid_request' });
    expect(opts.serverRepo.setMaxChats).not.toHaveBeenCalled();
  });

  it('refuses a missing maxChats field with 400', async () => {
    const opts = makeOpts();
    const res = await put(opts, {});

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'invalid_request' });
    expect(opts.serverRepo.setMaxChats).not.toHaveBeenCalled();
  });

  it('answers 404 for a server that does not exist and changes nothing', async () => {
    const opts = makeOpts(null);
    const res = await put(opts, { maxChats: 4 });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Server not found' });
    expect(opts.serverRepo.setMaxChats).not.toHaveBeenCalled();
  });

  it.each([false, true])('refuses a task token even with AZITO_SCOPED_AUTH=%s, and changes nothing', async (scopedAuthEnabled) => {
    const opts = makeOpts();
    const app = Fastify();
    registerAuthHook(app, {
      verifyUiToken: () => false,
      taskTokenRepo: { verify: () => true },
      clients: { authenticate: () => null },
      sessionKeys: { authenticate: () => null },
      connections: {} as never,
      isMediaToken: () => false,
      isDevtoolsPath: () => false,
      auditLogService: { record: () => {} } as never,
      scopedAuthEnabled,
    });
    await app.register(serversRoutes, opts);
    try {
      const res = await app.inject({
        method: 'PUT', url: '/api/servers/box/max-chats',
        headers: { authorization: `Bearer ${formatTaskToken(7, 'b'.repeat(64))}` },
        payload: { maxChats: 3 },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: 'operator_required' });
      expect(opts.serverRepo.setMaxChats).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
