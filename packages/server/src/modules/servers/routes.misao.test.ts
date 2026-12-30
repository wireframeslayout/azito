import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import serversRoutes from './routes';
import type { ServersRouteOptions } from './routes';
import type { IServerRepository, ServerConfig } from './Server';
import { KeyedMutex } from '../../shared/keyedMutex';
import { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { IMuxClient } from '../tmux/IMuxClient';

const TMUX_CAPS = { changeEvents: true, agentState: false, independentClients: true, copyMode: true };

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    name: 'srv', type: 'local', host: null, agentPort: null, agentToken: null, agentVersion: null, sshHost: null,
    hostProfile: null, sshHostFingerprint: null, isolationIntent: false, isolationVerifiedAt: null, isolationReport: null,
    isolationCleanupReport: null, maxChats: 8, defaultMux: 'tmux', muxRuntime: 'system', createdAt: '2026-01-01T00:00:00Z', ...overrides,
  };
}

function makeOpts(stored: ServerConfig | null, registerMisao = false): ServersRouteOptions {
  const serverRepo = {
    findAll: vi.fn(() => []), findByName: vi.fn(() => stored), create: vi.fn(), update: vi.fn(),
    updateAgentVersion: vi.fn(), updateHostProfile: vi.fn(), updateFingerprint: vi.fn(), clearFingerprint: vi.fn(), updateIsolationIntent: vi.fn(),
    findMetaByNames: vi.fn(() => []), updateIsolationReport: vi.fn(), updateIsolationCleanupReport: vi.fn(),
    updateIsolationVerification: vi.fn(), updateIsolationFailure: vi.fn(), delete: vi.fn(), setMaxChats: vi.fn(),
  } as IServerRepository;
  const muxDriverRegistry = new MuxDriverRegistry();
  muxDriverRegistry.register('tmux', { kind: 'tmux', caps: TMUX_CAPS } as unknown as IMuxClient);
  if (registerMisao) muxDriverRegistry.register('misao', { kind: 'misao', caps: TMUX_CAPS } as unknown as IMuxClient);
  return {
    serverRepo,
    hasStepRunsAtWork: () => false,
    serverAliasRepo: { resolve: (name: string) => name, findAll: () => [] },
    agentHostRecorder: { recordIfUnknown: vi.fn(async () => null), record: vi.fn(async () => null), forget: vi.fn() } as unknown as ServersRouteOptions['agentHostRecorder'],
    tmux: {} as ServersRouteOptions['tmux'],
    transportFactory: { invalidate: vi.fn(), hostProfileFor: (server: { hostProfile: unknown }) => server.hostProfile } as unknown as ServersRouteOptions['transportFactory'],
    windowRepo: { findByServer: vi.fn(() => []) } as unknown as ServersRouteOptions['windowRepo'],
    webhookToken: 'wh',
    uiToken: 'ui',
    harnessPrefix: '',
    serverIsolationMutex: new KeyedMutex(),
    harnessHash: 'testhash',
    harnessUpdater: { getLastResult: vi.fn() } as unknown as ServersRouteOptions['harnessUpdater'],
    scopedAuthEnabled: true,
    muxDriverRegistry,
    misaoDaemonStatus: vi.fn(async () => ({ installed: false, detail: 'daemon_unreachable' })),
  };
}

/** Gives the already registered misao driver a probe, as the hub's driver has. */
function muxProbe(opts: ServersRouteOptions, availability: { available: true } | { available: false; reason: 'not_installed' }): void {
  opts.muxDriverRegistry.register('misao', { kind: 'misao', caps: TMUX_CAPS } as unknown as IMuxClient, () => availability);
}

async function buildApp(opts: ServersRouteOptions) {
  const app = Fastify();
  await app.register(serversRoutes, opts);
  return app;
}

describe('POST /api/servers with defaultMux', () => {
  it('creates a local misao server', async () => {
    const opts = makeOpts(null);
    const res = await (await buildApp(opts)).inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', type: 'local', defaultMux: 'misao' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.create).toHaveBeenCalledWith('m', 'local', undefined, undefined, undefined, undefined, undefined, undefined, 'misao');
  });

  it('keeps the tmux runtime separate from the default mux', async () => {
    const opts = makeOpts(null);
    const res = await (await buildApp(opts)).inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', type: 'local', defaultMux: 'misao', muxRuntime: 'managed' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.create).toHaveBeenCalledWith('m', 'local', undefined, undefined, undefined, undefined, undefined, 'managed', 'misao');
  });

  it('accepts the legacy muxRuntime "misao" as defaultMux "misao"', async () => {
    const opts = makeOpts(null);
    const res = await (await buildApp(opts)).inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', type: 'local', muxRuntime: 'misao' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.create).toHaveBeenCalledWith('m', 'local', undefined, undefined, undefined, undefined, undefined, undefined, 'misao');
  });

  it('rejects unknown values', async () => {
    const opts = makeOpts(null);
    const app = await buildApp(opts);
    const bad = await app.inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', type: 'local', defaultMux: 'zellij' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'defaultMux must be "tmux" or "misao"' });
    const badRuntime = await app.inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', type: 'local', muxRuntime: 'herdr' } });
    expect(badRuntime.json()).toEqual({ error: 'muxRuntime must be "system" or "managed"' });
    expect(opts.serverRepo.create).not.toHaveBeenCalled();
  });

  it.each(['defaultMux', 'muxRuntime'] as const)('creates an agent server whose default mux is misao (%s)', async (field) => {
    const opts = makeOpts(null);
    const res = await (await buildApp(opts)).inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', type: 'agent', host: 'h', agentPort: 1, agentToken: 't', [field]: 'misao' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.create).toHaveBeenCalledWith('m', 'agent', 'h', 1, 't', undefined, undefined, undefined, 'misao');
  });

  it('installs the agent of a new misao-default server (misao is installed with it by the installer)', async () => {
    const install = vi.fn(async () => ({ success: true, host: '100.64.0.9', port: 3002, token: 'tok', version: 'v1', startMethod: 'systemd', steps: [], hostProfile: { platform: 'linux', arch: 'x64' } }));
    const opts = { ...makeOpts(null), agentInstaller: { install } as unknown as ServersRouteOptions['agentInstaller'] };
    const res = await (await buildApp(opts)).inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', host: 'u@h', autoInstall: true, defaultMux: 'misao' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.create).toHaveBeenCalledWith('m', 'agent', '100.64.0.9', 3002, 'tok', 'v1', 'u@h', undefined, 'misao', { platform: 'linux', arch: 'x64' });
  });
});

describe('POST /api/servers autoInstall: the default mux of a new agent server', () => {
  const install = (extra: Record<string, unknown>) => vi.fn(async () => ({ success: true, host: '100.64.0.9', port: 3002, token: 'tok', version: 'v1', startMethod: 'systemd', steps: [], ...extra }));
  const post = async (extra: Record<string, unknown>, payload: Record<string, unknown> = {}) => {
    const opts = { ...makeOpts(null), agentInstaller: { install: install(extra) } as unknown as ServersRouteOptions['agentInstaller'] };
    const res = await (await buildApp(opts)).inject({ method: 'POST', url: '/api/servers', payload: { name: 'm', host: 'u@h', autoInstall: true, ...payload } });
    return { res, create: opts.serverRepo.create as ReturnType<typeof vi.fn> };
  };

  it('is misao on a host without tmux, where misao was installed: nothing else could run there', async () => {
    const { create } = await post({ tmuxFound: false });
    expect(create.mock.calls[0][8]).toBe('misao');
  });

  it('stays the default (tmux) when the host has tmux', async () => {
    const { create } = await post({ tmuxFound: true });
    expect(create.mock.calls[0][8]).toBeUndefined();
  });

  it('keeps tmux when misao could not be installed, and says why', async () => {
    const { res, create } = await post({ tmuxFound: true, misaoError: 'The agent has no node-pty' });
    expect(create.mock.calls[0][8]).toBeUndefined();
    expect(res.json()).toMatchObject({ ok: true, misaoError: 'The agent has no node-pty' });
  });

  it('keeps what the request chose', async () => {
    const { create } = await post({ tmuxFound: false }, { defaultMux: 'tmux' });
    expect(create.mock.calls[0][8]).toBe('tmux');
  });
});

describe('PUT /api/servers/:name with defaultMux', () => {
  it('switches the default mux and keeps the stored tmux runtime', async () => {
    const opts = makeOpts(makeServer({ muxRuntime: 'managed' }));
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { defaultMux: 'misao' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.update).toHaveBeenCalledWith('srv', 'local', undefined, undefined, undefined, undefined, 'managed', 'misao');
  });

  it('changes the tmux runtime without touching the default mux', async () => {
    const opts = makeOpts(makeServer({ defaultMux: 'misao' }));
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { muxRuntime: 'managed' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.update).toHaveBeenCalledWith('srv', 'local', undefined, undefined, undefined, undefined, 'managed', 'misao');
  });

  it('accepts the legacy muxRuntime "misao" as defaultMux "misao"', async () => {
    const opts = makeOpts(makeServer());
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { muxRuntime: 'misao' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.update).toHaveBeenCalledWith('srv', 'local', undefined, undefined, undefined, undefined, 'system', 'misao');
  });

  it('rejects the legacy muxRuntime "misao" combined with defaultMux "tmux"', async () => {
    const opts = makeOpts(makeServer());
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { muxRuntime: 'misao', defaultMux: 'tmux' } });
    expect(res.statusCode).toBe(400);
    expect(opts.serverRepo.update).not.toHaveBeenCalled();
  });

  it('allows changing a misao server to an agent (its misao then runs through the agent)', async () => {
    const opts = makeOpts(makeServer({ defaultMux: 'misao' }));
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { type: 'agent', host: 'h', agentPort: 1, agentToken: 't' } });
    expect(res.statusCode).toBe(200);
    expect(opts.serverRepo.update).toHaveBeenCalledWith('srv', 'agent', 'h', 1, 't', undefined, 'system', 'misao');
  });

  it('allows moving a misao server to an agent in the same request that sets defaultMux "tmux"', async () => {
    const opts = makeOpts(makeServer({ defaultMux: 'misao' }));
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { type: 'agent', host: 'h', agentPort: 1, agentToken: 't', defaultMux: 'tmux' } });
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /api/servers/:name mux detail', () => {
  it('reports the registry reason when the misao driver is not registered', async () => {
    const opts = makeOpts(makeServer({ defaultMux: 'misao' }));
    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv' });
    expect(res.json().mux).toEqual({
      runtime: 'system', kind: 'misao', driverAvailable: false, caps: null, reason: 'driver_not_registered',
      kinds: [
        { kind: 'misao', driverAvailable: false, caps: null, reason: 'driver_not_registered' },
        { kind: 'tmux', driverAvailable: true, caps: TMUX_CAPS },
      ],
    });
  });

  it('shows the tmux runtime next to the misao kind', async () => {
    const opts = makeOpts(makeServer({ defaultMux: 'misao', muxRuntime: 'managed' }), true);
    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv' });
    expect(res.json().mux).toMatchObject({ runtime: 'managed', kind: 'misao', driverAvailable: true, caps: TMUX_CAPS });
  });

  it('lists every mux a local tmux server can host next to its default', async () => {
    const opts = makeOpts(makeServer());
    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv' });
    expect(res.json().mux).toEqual({
      runtime: 'system', kind: 'tmux', driverAvailable: true, caps: TMUX_CAPS,
      kinds: [
        { kind: 'tmux', driverAvailable: true, caps: TMUX_CAPS },
        { kind: 'misao', driverAvailable: false, caps: null, reason: 'driver_not_registered' },
      ],
    });
  });

  it('lists both muxes of an agent server too, each with its own availability', async () => {
    const opts = makeOpts(makeServer({ type: 'agent' }), true);
    muxProbe(opts, { available: false, reason: 'not_installed' });
    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv' });
    expect(res.json().mux).toEqual({
      runtime: 'system', kind: 'tmux', driverAvailable: true, caps: TMUX_CAPS,
      kinds: [
        { kind: 'tmux', driverAvailable: true, caps: TMUX_CAPS },
        { kind: 'misao', driverAvailable: false, caps: null, reason: 'not_installed' },
      ],
    });
  });
});

describe('POST /api/servers/:name/agent/install on a misao-default server', () => {
  it('reinstalls the agent (the installer sets misao up with it) and reports the change', async () => {
    const install = vi.fn(async () => ({ success: true, host: '100.64.0.9', port: 3002, token: 'tok', version: 'v1', startMethod: 'systemd', steps: [] }));
    const onServerChanged = vi.fn();
    const opts = { ...makeOpts(makeServer({ type: 'agent', defaultMux: 'misao', sshHost: 'u@h' })), agentInstaller: { install } as unknown as ServersRouteOptions['agentInstaller'], onServerChanged };
    const res = await (await buildApp(opts)).inject({ method: 'POST', url: '/api/servers/srv/agent/install' });
    expect(res.statusCode).toBe(200);
    expect(install).toHaveBeenCalledTimes(1);
    expect(onServerChanged).toHaveBeenCalledTimes(1);
  });
});

describe('onServerChanged', () => {
  it('is called with the previous and the stored server after a PUT', async () => {
    const onServerChanged = vi.fn();
    const opts = { ...makeOpts(makeServer({ type: 'agent', host: 'h', agentPort: 1, agentToken: 't' })), onServerChanged };
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { host: 'h2' } });
    expect(res.statusCode).toBe(200);
    expect(onServerChanged).toHaveBeenCalledTimes(1);
    expect(onServerChanged.mock.calls[0][0].previous.name).toBe('srv');
    expect(onServerChanged.mock.calls[0][0].next.name).toBe('srv');
  });

  it('is called with next null after a DELETE, and the cached transport is dropped', async () => {
    const onServerChanged = vi.fn();
    const opts = { ...makeOpts(makeServer({ type: 'agent' })), onServerChanged };
    const res = await (await buildApp(opts)).inject({ method: 'DELETE', url: '/api/servers/srv' });
    expect(res.statusCode).toBe(200);
    expect(onServerChanged).toHaveBeenCalledWith({ previous: expect.objectContaining({ name: 'srv' }), next: null });
    expect(opts.transportFactory.invalidate).toHaveBeenCalledWith('srv');
  });
});

describe('PUT /api/servers/:name onMuxChanged', () => {
  it('reports the previous and next server when the default mux changes', async () => {
    const onMuxChanged = vi.fn();
    const opts = { ...makeOpts(makeServer()), onMuxChanged };
    const res = await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { defaultMux: 'misao' } });
    expect(res.statusCode).toBe(200);
    expect(onMuxChanged).toHaveBeenCalledTimes(1);
    const { previous, next } = onMuxChanged.mock.calls[0][0];
    expect(previous.defaultMux).toBe('tmux');
    expect(next).toMatchObject({ name: 'srv', type: 'local', defaultMux: 'misao', muxRuntime: 'system' });
  });

  it('is also called when only the tmux runtime changes (the cached transport must be dropped)', async () => {
    const onMuxChanged = vi.fn();
    const opts = { ...makeOpts(makeServer()), onMuxChanged };
    await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { muxRuntime: 'managed' } });
    expect(onMuxChanged).toHaveBeenCalledTimes(1);
  });

  it('is not called when nothing about the mux changes', async () => {
    const onMuxChanged = vi.fn();
    const opts = { ...makeOpts(makeServer()), onMuxChanged };
    await (await buildApp(opts)).inject({ method: 'PUT', url: '/api/servers/srv', payload: { defaultMux: 'tmux', muxRuntime: 'system' } });
    expect(onMuxChanged).not.toHaveBeenCalled();
  });
});

describe('GET /api/servers/:name/install-status', () => {
  function withTransport(opts: ServersRouteOptions) {
    const exec = vi.fn(async () => ({ stdout: '', stderr: '', code: 0 }));
    const execMux = vi.fn(async () => ({ stdout: '', stderr: '', code: 1 }));
    // The host is not recorded, so the OS name is probed with `uname -s`; every other probe finds nothing.
    const run = vi.fn(async (spec: { file: string }) => ({ exitCode: 0, signal: null, stdout: spec.file === 'uname' ? 'Linux\n' : '', stderr: '' }));
    const transportFactory = {
      invalidate: vi.fn(),
      hostProfileFor: () => null,
      getTransport: vi.fn(() => ({ exec, execMux, run })),
    } as unknown as ServersRouteOptions['transportFactory'];
    return { exec, execMux, opts: { ...opts, transportFactory } };
  }

  it('reports the misao daemon for a misao server, and tmux as an optional row (installed or not)', async () => {
    const stored = makeServer({ defaultMux: 'misao' });
    const misaoDaemonStatus = vi.fn(async () => ({ installed: true, version: '0.2.0' }));
    const { opts } = withTransport({ ...makeOpts(stored), misaoDaemonStatus });

    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv/install-status' });

    const body = res.json();
    expect(body.misao).toEqual({ installed: true, version: '0.2.0' });
    expect(body.tmux).toMatchObject({ installed: false, optional: true });
    expect(body).toHaveProperty('node');
  });

  it('adds the misao row to a local tmux server while its daemon serves it', async () => {
    const stored = makeServer();
    const misaoDaemonStatus = vi.fn(async () => ({ installed: true, version: '0.2.0' }));
    const { opts } = withTransport({ ...makeOpts(stored, true), misaoDaemonStatus });

    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv/install-status' });

    expect(res.json()).toHaveProperty('tmux');
    expect(res.json().misao).toEqual({ installed: true, version: '0.2.0', optional: true });
  });

  it('reports an unreachable daemon as not installed', async () => {
    const stored = makeServer({ defaultMux: 'misao' });
    const misaoDaemonStatus = vi.fn(async () => ({ installed: false, detail: 'daemon_unreachable' }));
    const { opts } = withTransport({ ...makeOpts(stored), misaoDaemonStatus });

    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv/install-status' });

    expect(res.json().misao).toEqual({ installed: false, detail: 'daemon_unreachable' });
  });

  it('keeps the tmux check for a tmux server, and still lists misao as an optional row (it carries the service controls)', async () => {
    const stored = makeServer();
    const misaoDaemonStatus = vi.fn(async () => ({ installed: false, detail: 'daemon_unreachable' }));
    const { execMux, opts } = withTransport({ ...makeOpts(stored), misaoDaemonStatus });

    const res = await (await buildApp(opts)).inject({ method: 'GET', url: '/api/servers/srv/install-status' });

    expect(res.json()).toHaveProperty('tmux');
    expect(res.json().misao).toEqual({ installed: false, detail: 'daemon_unreachable', optional: true });
    expect(execMux).toHaveBeenCalledWith({ kind: 'tmux', args: ['-V'] });
  });
});
