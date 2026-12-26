// Characterization of the routes moved onto the API contract (#772): these answers are what the hand-registered routes
// gave before the move, including for inputs the contract does not describe. None of them may change.
import { describe, it, expect, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import healthRoutes from '../modules/health/routes';
import chatCommandsRoutes from '../modules/chat-commands/routes';
import notificationRoutes, { type NotificationRouteOptions } from '../modules/notifications/routes';
import resourceGuardRoutes, { type ResourceGuardRouteOptions } from '../modules/servers/resources/routes';
import { DeployModeDetector } from '../modules/system/DeployModeDetector';
import { installContractCheck, type ContractViolation } from '../shared/http/contractCheck';

const apps: FastifyInstance[] = [];
const violations: ContractViolation[] = [];
afterEach(async () => {
  // Whatever a test sends, every answer above must be one the contract describes.
  expect(violations.splice(0).filter((v) => v.part === 'response')).toEqual([]);
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const commands = [{ name: 'compact', description: 'compact', agentTypes: ['claude'], type: 'text', output: '/compact ${value}' }];
const measurement = {
  memAvailablePercent: 50, loadPerCore: null, memTotalBytes: 2, memAvailableBytes: 1,
  diskUsedPercent: null, diskUsedBytes: null, diskTotalBytes: null,
};
const settings = { enabled: true, memAvailablePercentMin: 10, loadPerCoreMax: 2 };

async function buildApp() {
  const app = Fastify();
  apps.push(app);
  installContractCheck(app, (violation) => violations.push(violation));
  const created = vi.fn();
  const listForAgentType = vi.fn(() => commands);
  await app.register(healthRoutes, { deployModeDetector: new DeployModeDetector('/home/test', false, 'x64'), scopedAuthEnabled: false });
  await app.register(chatCommandsRoutes, { chatCommandLoader: { listForAgentType } as never });
  await app.register(notificationRoutes, { pushSubRepo: { create: created } } as unknown as NotificationRouteOptions);
  await app.register(resourceGuardRoutes, {
    settingsRepo: { get: () => settings },
    resourceGuard: { measure: async () => ({ measurement, unavailable: null }) },
    serverRepo: { findByName: (name: string) => (name === 'my host' ? { name, type: 'local' } : null) },
    transportFactory: { getTransport: () => { throw new Error('no transport'); } },
    muxDriverRegistry: {},
  } as unknown as ResourceGuardRouteOptions);
  return { app, created, listForAgentType };
}

describe('GET /api/health', () => {
  it('keeps every field it had', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', version: 'dev', deployMode: 'source', scopedAuthEnabled: false });
    expect(res.json()).not.toHaveProperty('commit');
  });

  it('adds apiVersion and the feature list', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.json()).toMatchObject({ apiVersion: 1, features: [] });
  });
});

describe('GET /api/chat-commands', () => {
  it('answers the commands, extra query keys ignored', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/chat-commands?worker_type=claude&x=1' });
    expect([res.statusCode, res.json()]).toEqual([200, { commands }]);
  });

  it('passes a repeated worker_type through as it came', async () => {
    const { app, listForAgentType } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/chat-commands?worker_type=a&worker_type=b' });
    expect(res.statusCode).toBe(200);
    expect(listForAgentType).toHaveBeenCalledWith(['a', 'b']);
  });

  it('refuses a missing worker_type with the same body', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/chat-commands?worker_type=' });
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'worker_type is required' }]);
  });
});

describe('POST /api/notifications/subscribe', () => {
  const url = '/api/notifications/subscribe';
  const valid = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } };

  it('accepts extra fields and a lang of any type', async () => {
    const { app, created } = await buildApp();
    const res = await app.inject({ method: 'POST', url, payload: { ...valid, lang: 5, expirationTime: null } });
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true }]);
    expect(created).toHaveBeenCalledWith(valid.endpoint, 'p', 'a', 'en', null);
  });

  it('refuses the same inputs with the same bodies', async () => {
    const { app } = await buildApp();
    const missing = await app.inject({ method: 'POST', url, payload: {} });
    expect([missing.statusCode, missing.json()]).toEqual([400, { error: 'Invalid subscription: endpoint, keys.p256dh, keys.auth required' }]);
    const host = await app.inject({ method: 'POST', url, payload: { ...valid, endpoint: 'https://example.com/x' } });
    expect([host.statusCode, host.json()]).toEqual([400, { error: 'Unsupported push service host' }]);
    // No body at all has always been a 500: the move must not turn it into something else.
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(500);
  });
});

describe('GET /api/servers/:name/resources', () => {
  const expected = { ...settings, serverName: 'my host', type: 'local', measurement, unavailable: null };

  it('answers one server, with the path parameter decoded', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/servers/my%20host/resources' });
    expect([res.statusCode, res.json()]).toEqual([200, expected]);
  });

  it('adds the windows only for detail=1', async () => {
    const { app } = await buildApp();
    const detail = await app.inject({ method: 'GET', url: '/api/servers/my%20host/resources?detail=1' });
    expect(detail.json()).toEqual({ ...expected, windows: [] });
    const other = await app.inject({ method: 'GET', url: '/api/servers/my%20host/resources?detail=true' });
    expect(other.json()).toEqual(expected);
  });

  it('answers 404 for an unknown server', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/servers/nope/resources' });
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'Server not found' }]);
  });
});
