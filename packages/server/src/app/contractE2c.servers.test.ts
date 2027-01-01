// What the server routes answered before they moved onto the contract (#775). The snapshot is from that code. Probes of a
// host are stubbed: every answer reads the same on every OS.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import serversRoutes, { type ServersRouteOptions } from '../modules/servers/routes';
import resourceGuardRoutes from '../modules/servers/resources/routes';
import agentUninstallRoutes from '../modules/servers/agent-deploy/agentUninstallRoutes';
import agentMisaoRoutes from '../modules/system/misao/agentMisaoRoutes';
import { SqliteServerRepository } from '../modules/servers/SqliteServerRepository';
import { SqliteResourceGuardSettingsRepository } from '../modules/servers/resources/SqliteResourceGuardSettingsRepository';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { initSecretBox } from '../shared/crypto/SecretBox';
import { KeyedMutex } from '../shared/keyedMutex';
import { mapAppError } from './mapAppError';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const profile = { platform: 'linux', arch: 'x64' };
const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
const transport = {
  hostProfile: profile,
  execMux: async () => ok('tmux 3.4'),
  exec: async () => ok('/usr/bin/chromium\n1.0'),
  // The branch list asks for full refs; every other command answers the same lines by their short names.
  run: async (spec: { args?: readonly string[] }) => ({
    exitCode: 0, stderr: '',
    stdout: spec.args?.includes('--format=%(refname)')
      ? 'refs/heads/main\nrefs/remotes/origin/main\nrefs/remotes/origin/HEAD\nrefs/heads/feat\n'
      : 'main\norigin/main\norigin/HEAD\nfeat\n',
  }),
  files: () => ({}),
};
const steps = [{ step: 'ssh', status: 'ok', message: 'm' }];
const resources = { measurement: { memAvailablePercent: 50, loadPerCore: null, memTotalBytes: 2, memAvailableBytes: 1, diskUsedPercent: null, diskUsedBytes: null, diskTotalBytes: null }, unavailable: null };

let app: FastifyInstance;
let db: SqliteDatabase;
let root: string;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-servers-'));
  const guard = createSecretFileGuard(process.platform, process.env);
  initSecretBox(path.join(root, 'master.key'), guard);
  db = openDatabase(path.join(root, 'data.db'), { secretFileGuard: guard });
  const serverRepo = new SqliteServerRepository(db);
  app = Fastify();
  const defaultHandler = app.errorHandler;
  app.setErrorHandler((err, request, reply) => {
    const mapped = mapAppError(err);
    if (mapped) return reply.status(mapped.status).send(mapped.body);
    return defaultHandler.call(app, err, request, reply);
  });
  app.addHook('onRequest', async (request) => { request.principal = { class: request.headers['x-who'] === 'task' ? 'task' : 'operator' }; });
  const transportFactory = {
    getTransport: () => transport, hostProfileFor: () => profile, invalidate: vi.fn(),
    getAgentTransport: () => ({ ...transport, fetchHealth: async () => ({ version: 'v1', pid: 1, uptime: 1 }) }),
  };
  const serverIsolationMutex = new KeyedMutex();
  const installed = { success: true, host: 'h', port: 4000, token: 't'.repeat(8), version: 'v1', startMethod: 'systemd', hostProfile: profile, tmuxFound: true };
  await app.register(serversRoutes, {
    hasStepRunsAtWork: () => false,
    serverRepo, transportFactory, serverIsolationMutex, serverAliasRepo: { findAll: () => [{ oldName: 'old', newName: 'box' }] },
    tmux: {}, agentHostRecorder: { recordIfUnknown: async () => null, forget: () => {} },
    agentInstaller: { install: async (_h: string, on: (p: unknown) => void) => { on(steps[0]); return installed; } },
    agentBundler: { getBundleHashIfBuilt: () => 'v1' },
    harnessInstaller: { install: async () => ({ success: true, steps }), installLocal: async () => ({ success: false, steps, error: 'e' }) },
    tmuxInstaller: { install: async () => ({ success: true, version: '3.4' }) },
    projectServerRepo: { find: () => ({ workingDirectory: '/w' }) }, projectRepo: {},
    repoDiscovery: { checkPathStatus: async (_s: unknown, p: string) => ({ exists: p !== '/none', isGitRepository: true }), discover: async () => [{ relativePath: '.', absolutePath: '/w', remotes: [{ name: 'origin', url: 'https://github.com/o/r.git', parsed: { provider: 'github', owner: 'o', repoName: 'r' } }] }] },
    windowRepo: { findByServer: () => [] }, webhookToken: 'w', uiToken: 'u', harnessPrefix: '', harnessHash: 'h',
    harnessUpdater: { getLastResult: () => undefined }, scopedAuthEnabled: false,
    muxDriverRegistry: { resolveKind: () => ({ caps: { changeEvents: true, agentState: false, independentClients: true, copyMode: true } }), availabilityFor: () => ({ available: true }), resolve: () => ({}) },
    misaoDaemonStatus: async () => ({ installed: false, detail: 'not_installed' }),
  } as unknown as ServersRouteOptions);
  await app.register(resourceGuardRoutes, {
    settingsRepo: new SqliteResourceGuardSettingsRepository(db), resourceGuard: { measure: async () => resources }, serverRepo, transportFactory, muxDriverRegistry: {},
  } as never);
  await app.register(agentUninstallRoutes, { serverRepo, serverIsolationMutex, hubId: 'hub-1', agentInstaller: { uninstallFromWindowsHost: async () => ({}) } } as never);
  await app.register(agentMisaoRoutes, { serverRepo, transportFactory, serverIsolationMutex, installer: {}, misaoServers: {}, onInstalled: () => {} } as never);
});
afterAll(async () => {
  await app.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const box = '/api/servers/box';
const CALLS: Call[] = [
  ['POST', '/api/servers', { name: 'local', type: 'local' }],
  ['POST', '/api/servers', { name: 'two', type: 'local' }],
  ['POST', '/api/servers', { name: 'box', type: 'agent', host: 'h', agentPort: 4000, agentToken: 'secret', extra: 1 }],
  ['POST', '/api/servers', { name: 'box', type: 'agent', host: 'h', agentPort: 4000, agentToken: 'secret' }],
  ['POST', '/api/servers', { name: 'auto', autoInstall: true, host: 'u@h' }],
  ['POST', '/api/servers', { name: 'auto2', autoInstall: true }],
  ['POST', '/api/servers', { name: 'bad/name', type: 'local' }],
  ['POST', '/api/servers', { type: 'local' }],
  ['POST', '/api/servers', { name: 'x', type: 'ssh' }],
  ['POST', '/api/servers', { name: 'x', type: 'agent' }],
  ['POST', '/api/servers', { name: 'x', defaultMux: 'zz' }],
  ['GET', '/api/servers'],
  ['GET', box],
  ['GET', '/api/servers/none'],
  ['PUT', box, { sshHost: 'u@h', muxRuntime: 'managed' }],
  ['PUT', box, { isolationIntent: 'yes' }],
  ['PUT', box, { isolationIntent: true }],
  ['PUT', '/api/servers/local', { isolationIntent: true }],
  ['PUT', box, { defaultMux: 'zz' }],
  ['PUT', '/api/servers/none', {}],
  ['PUT', `${box}/max-chats`, { maxChats: 3 }],
  ['PUT', `${box}/max-chats`, { maxChats: null }],
  ['PUT', `${box}/max-chats`, { maxChats: 65 }],
  ['PUT', '/api/servers/none/max-chats', { maxChats: 3 }],
  ['POST', `${box}/agent/install`],
  ['POST', '/api/servers/local/agent/install'],
  ['POST', `${box}/harness/install`, { azito_url: 'http://hub:3001' }],
  ['POST', `${box}/harness/install`, {}],
  ['POST', `${box}/harness/install`, { azito_url: 'x' }],
  ['POST', '/api/servers/local/harness/install', { azito_url: 'http://hub' }],
  ['POST', `${box}/isolation/doctor`],
  ['GET', `${box}/status`],
  ['GET', '/api/servers/local/status'],
  ['GET', '/api/servers/none/status'],
  ['GET', `${box}/install-status`],
  ['GET', '/api/servers/local/install-status'],
  ['POST', `${box}/install-tmux`],
  ['POST', '/api/servers/local/install-tmux'],
  ['POST', `${box}/apply-tmux-config`],
  ['GET', `${box}/branches?project_id=1`],
  ['GET', `${box}/branches?q=fe&working_directory=%2Fw`],
  ['GET', `${box}/branches?working_directory=rel`],
  ['GET', `${box}/discover-repositories?path=%2Fw`],
  ['GET', `${box}/discover-repositories?path=%2Fnone`],
  ['GET', `${box}/discover-repositories`],
  ['GET', `${box}/editor-uri?path=%2Fw%2Fa.txt&editor=vscode`],
  ['GET', `${box}/editor-uri?path=%2Fw%2Fa.txt&editor=zed`],
  ['GET', `${box}/editor-uri?path=%2Fw`],
  ['GET', `${box}/editor-uri`],
  ['DELETE', `${box}/ssh-fingerprint`],
  ['DELETE', '/api/servers/none/ssh-fingerprint'],
  ['GET', '/api/settings/resource-guard'],
  ['PUT', '/api/settings/resource-guard', { enabled: false, memAvailablePercentMin: 5, loadPerCoreMax: 3, extra: 1 }],
  ['PUT', '/api/settings/resource-guard', { enabled: 'x' }],
  ['PUT', '/api/settings/resource-guard'],
  ['GET', '/api/servers/resources'],
  ['POST', `${box}/agent/uninstall`, {}],
  ['POST', `${box}/agent/uninstall`, { removeMisao: 'x' }],
  ['GET', `${box}/install-misao`],
  ['GET', '/api/servers/none/install-misao'],
  ['POST', '/api/servers/local/install-misao'],
  ['POST', '/api/servers/local/update-misao'],
  ['POST', '/api/servers/none/install-misao'],
  ['DELETE', '/api/servers/auto'],
  ['DELETE', '/api/servers/none'],
];

describe('server routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('treat unusual bodies the same, for the operator and for a refused caller', async () => {
    const calls = [
      ...bodyVariants('POST', '/api/servers'),
      ...bodyVariants('PUT', box),
      ...bodyVariants('POST', `${box}/harness/install`),
      ...bodyVariants('POST', `${box}/agent/uninstall`),
      ...bodyVariants('POST', `${box}/agent/uninstall`, { 'x-who': 'task' }),
      ...bodyVariants('PUT', '/api/settings/resource-guard'),
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
