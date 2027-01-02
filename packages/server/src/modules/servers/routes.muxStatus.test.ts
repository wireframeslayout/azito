import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import serversRoutes from './routes';
import type { ServersRouteOptions } from './routes';
import type { IServerRepository, ServerConfig } from './Server';
import { KeyedMutex } from '../../shared/keyedMutex';
import { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { MisaoConnection, type MisaoSdk } from '../tmux/misao/MisaoConnection';
import { describeMisaoDaemon } from '../tmux/misao/misaoDriver';
import { checkTmuxStatus, describeDefaultMuxProblem, misaoStatusItem } from './muxStatus';

const local = (defaultMux: 'tmux' | 'misao'): ServerConfig => ({
  name: 'local', type: 'local', host: null, agentPort: null, agentToken: null, agentVersion: null, sshHost: null,
  hostProfile: null, sshHostFingerprint: null, isolationIntent: false, isolationVerifiedAt: null, isolationReport: null,
  isolationCleanupReport: null, maxChats: 8, defaultMux, muxRuntime: 'system', createdAt: '2026-01-01T00:00:00Z',
});

async function statusOf(server: ServerConfig, exec: () => Promise<{ stdout: string; stderr: string; code: number }>, misao: ServersRouteOptions['misaoDaemonStatus']) {
  const opts: ServersRouteOptions = {
    serverRepo: { findByName: () => server, findAll: () => [] } as unknown as IServerRepository,
    hasStepRunsAtWork: () => false,
    serverAliasRepo: { resolve: (name: string) => name, findAll: () => [] },
    agentHostRecorder: { recordIfUnknown: vi.fn(async () => null), record: vi.fn(async () => null), forget: vi.fn() } as unknown as ServersRouteOptions['agentHostRecorder'],
    misaoDaemonStatus: misao,
    tmux: {} as ServersRouteOptions['tmux'],
    transportFactory: { getTransport: () => ({ execMux: exec }), getAgentTransport: () => ({ fetchHealth: async () => ({ version: 'test' }) }), invalidate: vi.fn() } as unknown as ServersRouteOptions['transportFactory'],
    windowRepo: { findByServer: vi.fn(() => []) } as unknown as ServersRouteOptions['windowRepo'],
    webhookToken: 'wh',
    uiToken: 'ui',
    harnessPrefix: '',
    serverIsolationMutex: new KeyedMutex(),
    harnessHash: 'testhash',
    harnessUpdater: { getLastResult: vi.fn() } as unknown as ServersRouteOptions['harnessUpdater'],
    scopedAuthEnabled: true,
    muxDriverRegistry: new MuxDriverRegistry(),
  };
  const app = Fastify();
  await app.register(serversRoutes, opts);
  return (await app.inject({ method: 'GET', url: '/api/servers/local/status' })).json();
}

describe('GET /api/servers/:name/status is per mux', () => {
  it('returns agent status when server.info does not answer', async () => {
    vi.useFakeTimers();
    class FakeClient {
      listener: (state: { status: string }) => void = () => {};
      onStateChange(cb: (state: { status: string }) => void) { this.listener = cb; }
      onGap() {} onSubscriptionError() {} onError() {}
      async connect() { this.listener({ status: 'connected' }); }
      request() { return new Promise(() => {}); }
      close() { this.listener({ status: 'closed' }); }
    }
    class FakeError extends Error {}
    const sdk = { MisaoClient: FakeClient, MisaoConnectionError: FakeError, MisaoProtocolVersionError: FakeError, MisaoRpcError: FakeError, DEFAULT_BACKOFF: {}, computeBackoffDelay: () => 100 } as unknown as MisaoSdk;
    const connection = new MisaoConnection({ connect: async () => { throw new Error('unused'); }, sdk, log: { warn: vi.fn() } });
    try {
      await connection.start();
      const result = statusOf({ ...local('misao'), type: 'agent' }, async () => ({ stdout: 'tmux 3', stderr: '', code: 0 }), () => describeMisaoDaemon(connection));
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await result).mux.misao).toEqual({ available: false, detail: 'daemon_unreachable' });
    } finally { connection.close(); vi.useRealTimers(); }
  });

  it('reports a misao-only host as online without a problem even though tmux is not installed', async () => {
    const tmuxMissing = async () => { throw Object.assign(new Error('spawn tmux ENOENT'), { code: 'ENOENT' }); };
    const body = await statusOf(local('misao'), tmuxMissing, async () => ({ installed: true, version: '0.3.0', daemonVersion: '0.2.0' }));

    expect(body.status).toBe('online');
    expect(body.mux.misao).toEqual({ available: true, version: '0.2.0' });
    expect(body.mux.tmux).toMatchObject({ available: false });
    expect(body.message).toBeUndefined();
  });

  it('says what is wrong when the default mux itself is down', async () => {
    const body = await statusOf(local('misao'), async () => ({ stdout: 'tmux 3.4', stderr: '', code: 0 }), async () => ({ installed: false, detail: 'daemon_unreachable' }));

    expect(body.status).toBe('online');
    expect(body.mux.tmux).toEqual({ available: true, version: 'tmux 3.4' });
    expect(body.mux.misao).toEqual({ available: false, detail: 'daemon_unreachable' });
    expect(body.message).toBe('misao: the misao service could not be reached');
  });

  it('keeps a tmux-default host on tmux: a missing tmux is the problem, an absent misao daemon is not', async () => {
    const body = await statusOf(local('tmux'), async () => ({ stdout: '', stderr: 'tmux: not found', code: 127 }), async () => ({ installed: false, detail: 'daemon_unreachable' }));

    expect(body.message).toBe('tmux not found');
    expect(body.mux.tmux.available).toBe(false);
  });
});

describe('muxStatus helpers', () => {
  it('asks the transport\'s own tmux for its version (the transport knows the runtime, managed or system)', async () => {
    const execMux = vi.fn(async () => ({ stdout: 'tmux 3.5\n', stderr: '', code: 0 }));
    expect(await checkTmuxStatus({ execMux })).toEqual({ available: true, version: 'tmux 3.5' });
    expect(execMux).toHaveBeenCalledWith({ kind: 'tmux', args: ['-V'] });
  });

  it('reports a tmux that exited non-zero as not found', async () => {
    expect(await checkTmuxStatus({ execMux: async () => ({ stdout: '', stderr: 'x', code: 127 }) })).toEqual({ available: false, detail: 'tmux not found' });
  });

  it('turns an exec failure into a status instead of throwing', async () => {
    const status = await checkTmuxStatus({ execMux: async () => { throw new Error('connection reset'); } });
    expect(status).toEqual({ available: false, detail: 'connection reset' });
  });

  it('maps a daemon check to a status entry', () => {
    expect(misaoStatusItem({ installed: true })).toEqual({ available: true });
    expect(misaoStatusItem({ installed: false, detail: 'protocol_incompatible' })).toEqual({ available: false, detail: 'protocol_incompatible' });
  });

  it('has no problem to report while the default mux answers', () => {
    expect(describeDefaultMuxProblem({ type: 'local', defaultMux: 'misao' }, { misao: { available: true }, tmux: { available: false } })).toBeUndefined();
  });
});
