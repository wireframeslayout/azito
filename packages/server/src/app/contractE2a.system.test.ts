// What the small operator routes answered before they moved onto the contract (#773). The snapshot is from that code.
import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import systemRoutes from '../modules/system/routes';
import usageRoutes from '../modules/usage/routes';
import supervisorsRoutes from '../modules/supervisors/routes';
import auditLogRoutes from '../modules/audit/routes';
import { MisaoServiceError } from '../modules/system/misao/MisaoServiceError';
import type { UpdateProgressResponse, UpdateStatusResponse, VersionEntry } from '../modules/system/SystemUpdateService';
import type { SupervisorEntry } from '../modules/supervisors/SupervisorRegistry';
import type { AuditLogRow } from '../shared/audit/AuditLogRepository';
import type { MisaoServiceStatus } from '@azito/shared';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const status: UpdateStatusResponse = {
  status: 'update-available', currentVersion: 'v1.0.0', currentCommit: 'abc', latestVersion: 'v1.1.0', latestCommit: 'def',
  latestDate: '2026-01-01', commits: [{ sha: 'def', message: 'm' }], commitsBehind: 1, repo: 'o/r', deployMode: 'systemd',
  runningTasks: 0, disabledReason: null, channel: 'stable', missingAsset: null, diagnosticsEnabled: false,
};
const progress: UpdateProgressResponse = {
  state: {
    status: 'failed', step: 'verify', fromVersion: 'a', toVersion: 'b', startedAt: 's', completedAt: 'c', error: 'e', note: 'n',
    steps: [{ step: 'download', status: 'ok', message: '' }],
  },
  log: ['line'],
  logPath: '/data/update.log',
};
const versions: VersionEntry[] = [{ version: 'v1.1.0', publishedAt: 'p', prerelease: false, relation: 'newer' }];
const misaoStatus: MisaoServiceStatus = {
  managed: true, serviceManager: 'systemd', serviceInstalled: true, serviceState: 'active', bundledVersion: '1', installedVersion: '1',
  daemon: { reachable: true, version: '1', protocolVersion: '1' }, socketPath: '/s', socketSetting: 'managed', needsHubRestart: false, updateAvailable: false,
};
const supervisor: SupervisorEntry = {
  serverName: 'local', target: 'a:1', taskId: null, unitId: null, pid: 1, childCommand: 'claude', connectedAt: 1, lastHeartbeatAt: 2,
  ready: true, bound: false, lastActivityFrameAt: null, lastReportedState: null, lastReportedStatus: null, lastReportedDecidedBy: null, muxPaneRef: null,
};
const audit: AuditLogRow = { id: 1, ts: 't', actorClass: 'task', actorId: 2, event: 'e', detail: { a: 1 } };

let app: FastifyInstance;
afterEach(() => app.close());

async function build(started: { started: boolean; error?: string } = { started: true }) {
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = { class: request.headers['x-who'] === 'task' ? 'task' : 'operator' }; });
  const misaoService = {
    status: async () => misaoStatus,
    install: async () => misaoStatus,
    start: async () => { throw new MisaoServiceError('not_installed', 'nothing installed'); },
    update: async () => misaoStatus,
  };
  const systemUpdateService = {
    getStatus: async () => status, getProgress: () => progress, startUpdate: async () => started,
    fetchAvailableVersions: async () => ({ versions }), clearCache: () => {},
  };
  const channelResolver = { resolveChannel: () => 'rc', updateChannelKind: () => {} };
  await app.register(systemRoutes, { systemUpdateService, channelResolver, misaoService } as never);
  await app.register(usageRoutes, { usageService: { collect: async () => ({ claude: { inputTokens: 1, byModel: {} } }) } } as never);
  await app.register(supervisorsRoutes, { supervisorRegistry: { snapshot: () => [supervisor, { ...supervisor, windowId: 3 }] } } as never);
  await app.register(auditLogRoutes, { auditLogService: { list: (limit: number) => [{ ...audit, id: limit }] } } as never);
}

const CALLS: Call[] = [
  ['GET', '/api/system/update/status'],
  ['GET', '/api/system/update/progress'],
  ['GET', '/api/system/update/channel'],
  ['GET', '/api/system/update/versions'],
  ['PUT', '/api/system/update/channel', { channel: 'stable', extra: 1 }],
  ['PUT', '/api/system/update/channel', { channel: 'beta' }],
  ['PUT', '/api/system/update/channel'],
  ['POST', '/api/system/update'],
  ['POST', '/api/system/update', { version: 'v1.2.0' }],
  ['POST', '/api/system/update', { version: 'latest' }],
  ['POST', '/api/system/update', { version: 5 }],
  ['GET', '/api/system/misao'],
  ['POST', '/api/system/misao/install'],
  ['POST', '/api/system/misao/install', { replaceSocketSetting: 'yes' }],
  ['POST', '/api/system/misao/start'],
  ['POST', '/api/system/misao/update'],
  ['POST', '/api/system/misao/update', { closeAllPanes: true }],
  ['GET', '/api/usage'],
  ['GET', '/api/supervisors'],
  ['GET', '/api/audit-log'],
  ['GET', '/api/audit-log?limit=9999&x=1'],
  ['GET', '/api/audit-log?limit=abc'],
  ['GET', '/api/audit-log?limit=1&limit=2'],
];

describe('system, usage, supervisors and audit routes', () => {
  it('answer as recorded', async () => {
    await build();
    const progressResponse = await app.inject({ method: 'GET', url: '/api/system/update/progress' });
    expect(JSON.parse(progressResponse.body)).toMatchObject({ logPath: '/data/update.log' });
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('answer 409 when an update cannot start', async () => {
    await build({ started: false, error: 'running' });
    expect(await recordResponses(app, [['POST', '/api/system/update']])).toMatchSnapshot();
  });

  // With the guard as a preHandler the body is read first: a refused caller with a broken body hears about the body.
  it('treats unusual bodies the same, for the operator and for a refused caller', async () => {
    await build();
    const calls = [
      ...bodyVariants('PUT', '/api/system/update/channel'),
      ...bodyVariants('POST', '/api/system/misao/install'),
      ...bodyVariants('POST', '/api/system/misao/install', { 'x-who': 'task' }),
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
