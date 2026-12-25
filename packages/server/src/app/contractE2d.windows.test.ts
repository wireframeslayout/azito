import { NO_CONVERSATIONS } from '../modules/agents/testing/noConversations';
// What the window routes answered before they moved onto the contract (#776). The snapshot is from that code. Real window rows
// on a database in memory; the mux is a stub.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import windowsRoutes, { type WindowsRouteOptions } from '../modules/windows/routes';
import { SqliteWindowRepository } from '../modules/windows/SqliteWindowRepository';
import { SqliteProjectRepository } from '../modules/projects/SqliteProjectRepository';
import { SqliteTaskRepository } from '../modules/tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../modules/tasks/tokens/SqliteTaskTokenRepository';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { KeyedMutex } from '../shared/keyedMutex';
import { mapAppError } from './mapAppError';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const done = { code: 0, stdout: '', stderr: '' };
const driver = {
  listWorkspaces: async () => [{ name: 'azito', windows: [{ name: 'found', ref: undefined }] }],
  resolvePane: async () => 'h', sendKeysToHandle: async () => {}, captureScreen: async () => ({ stdout: 'screen' }),
  closeWindow: async () => done, renameWindowByRef: async () => done, focusWindow: async () => {}, splitPaneByHandle: async () => ({ result: done }),
  zoomPaneByHandle: async () => done, unzoomPaneByHandle: async () => done, setPaneTitle: async () => done, closePane: async () => done,
  listPanes: async () => [{ index: 1, handle: 'h' }, { index: 2, handle: 'h2' }], killPaneByHandle: async () => done,
};
const layout = { layout: 'x', panes: [{ index: 1, command: null, workingDirectory: null, title: null }] };

let app: FastifyInstance;
let db: SqliteDatabase;

beforeAll(async () => {
  db = openDatabase(':memory:', { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  const windowRepo = new SqliteWindowRepository(db);
  const projectRepo = new SqliteProjectRepository(db, windowRepo);
  const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  projectRepo.create('P', 'p');
  app = Fastify();
  const defaultHandler = app.errorHandler;
  app.setErrorHandler((err, request, reply) => {
    const mapped = mapAppError(err);
    if (mapped) return reply.status(mapped.status).send(mapped.body);
    return defaultHandler.call(app, err, request, reply);
  });
  const srv = { name: 'local', type: 'local', defaultMux: 'tmux', host: null };
  await app.register(windowsRoutes, {
    windowRepo, projectRepo,
    taskRepo: { findById: (id: number) => (id === 1 ? { id: 1, inputTrust: 'trusted' } : taskRepo.findById(id)) },
    tmux: {},
    muxDriverRegistry: {
      resolve: () => driver, availabilityFor: () => ({ available: true }), supportedKinds: () => ['tmux'],
      resolveKind: () => ({ listWorkspaces: async () => [], hasWindow: async () => false }),
    },
    serverRepo: { findByName: (name: string) => (name === 'local' ? srv : null) },
    transportFactory: { hostProfileFor: () => ({ platform: 'linux', arch: 'x64' }) },
    respawnService: { respawn: async () => ({ tmuxTarget: 'azito:again' }), capturePaneLayout: async () => layout, isTaskExecutionAllowed: () => true },
    sleepService: { canSleep: (w: { windowType: string }) => w.windowType === 'agent', sleep: async () => {} },
    sessionStrategyFactory: { conversations: NO_CONVERSATIONS, create: (type: string | null) => ({ supportsSession: type === 'claude', needsPostLaunchScan: true, buildNewSessionArgs: () => [], scanSessionId: async () => null }) },
    sessionCaptureService: { scheduleInitialScan: () => {} },
    supervisorRegistry: { snapshot: () => [], hasRecentChildExit: () => false, issueLaunch: () => ({}), clearExitMarker: () => {} },
    windowActivityStatusService: { list: async () => [{ windowId: 1, serverName: 'local', target: 'azito:w', status: 'idle', completedAt: null, interruptedAt: null }] },
    harnessPrefix: '', uiToken: 'u', buildSecondaryWindowEnv: () => ({}), serverIsolationMutex: new KeyedMutex(),
    resourceGuard: { check: async () => ({ ok: true, skipped: null }) },
    notificationBus: { emit: vi.fn() },
  } as unknown as WindowsRouteOptions);
});
afterAll(async () => {
  await app.close();
  db.close();
});

const w = '/api/windows/1';
const CALLS: Call[] = [
  ['GET', '/api/projects/1/windows'],
  ['GET', '/api/projects/9/windows'],
  ['POST', '/api/projects/1/windows', { server_name: 'local', tmux_target: 'azito:w', label: 'L', window_type: 'agent', worker_type: 'claude', working_directory: '/w' }],
  ['POST', '/api/projects/1/windows', { server_name: 'local', tmux_target: 'azito:w' }],
  ['POST', '/api/projects/1/windows', { server_name: 'local', ref: 'zz' }],
  ['POST', '/api/projects/1/windows', { server_name: 'local', tmux_target: 'azito:x', worker_model: 'a b' }],
  ['POST', '/api/projects/1/windows', { server_name: 'local', tmux_target: 'azito:x', agent_session_id: 'zz' }],
  ['POST', '/api/projects/1/windows', { server_name: 'local', tmux_target: 'azito:x', extra: 1 }],
  ['POST', '/api/projects/1/windows', {}],
  ['POST', '/api/projects/9/windows', {}],
  ['POST', '/api/projects/1/windows/session', { server_name: 'local', session: 'azito' }],
  ['POST', '/api/projects/1/windows/session', { server_name: 'local', session: 'none' }],
  ['POST', '/api/projects/1/windows/session', { server_name: 'local', session: 'azito', kind: 'zz' }],
  ['POST', '/api/projects/1/windows/session', { server_name: 'none', session: 'azito' }],
  ['POST', '/api/projects/1/windows/session', {}],
  ['GET', '/api/projects/1/windows'],
  ['GET', '/api/tasks/1/windows'],
  ['GET', '/api/tasks/9/windows'],
  ['POST', '/api/tasks/9/windows', {}],
  ['POST', '/api/tasks/1/windows', {}],
  ['POST', '/api/tasks/1/windows', { server_name: 'local', ref: 'zz' }],
  ['PUT', w, { label: ' n ', agent_session_id: null, launch_command: 'c', working_directory: '/x' }],
  ['PUT', w, { window_type: 'zz' }],
  ['PUT', w, { window_type: 'agent', worker_type: null }],
  ['PUT', w, { worker_model: 'a b' }],
  ['PUT', w, { extra: 1 }],
  ['PUT', '/api/windows/99', {}],
  ['POST', `${w}/launch-agent`, { command: 'claude' }],
  ['POST', `${w}/launch-agent`, {}],
  ['POST', `${w}/launch-agent`, { command: 'x', extra: 1 }],
  ['POST', '/api/windows/99/launch-agent', { command: 'x' }],
  ['POST', `${w}/respawn`, {}],
  ['POST', `${w}/respawn`, { force: 'x' }],
  ['POST', '/api/windows/99/respawn', {}],
  ['POST', `${w}/sleep`],
  ['POST', '/api/windows/99/sleep'],
  ['POST', `${w}/capture-panes`],
  ['POST', '/api/windows/99/capture-panes'],
  ['POST', `${w}/capture-session`],
  ['POST', '/api/windows/2/capture-session'],
  ['POST', '/api/windows/99/capture-session'],
  ['GET', '/api/windows/pane-loading-state?windowId=1'],
  ['GET', '/api/windows/pane-loading-state?server_name=local&tmux_target=azito:w'],
  ['GET', '/api/windows/pane-loading-state'],
  ['GET', '/api/windows/pane-loading-state?windowId=99'],
  ['GET', '/api/windows/activity-status'],
  ['PUT', `${w}/rename`, { name: 'renamed' }],
  ['PUT', `${w}/rename`, {}],
  ['PUT', '/api/windows/99/rename', { name: 'x' }],
  ['POST', `${w}/focus`],
  ['POST', '/api/windows/99/focus'],
  ['POST', `${w}/panes`, { direction: 'h', ordinal: 1 }],
  ['POST', `${w}/panes`, { extra: 1 }],
  ['POST', '/api/windows/99/panes', {}],
  ['GET', `${w}/panes/1/capture?start=0&end=5`],
  ['GET', `${w}/panes/1/capture?history=10`],
  ['GET', '/api/windows/99/panes/1/capture'],
  ['POST', `${w}/panes/1/send-keys`, { keys: ['a'] }],
  ['POST', `${w}/panes/1/send-keys`, {}],
  ['POST', `${w}/panes/1/zoom`],
  ['POST', `${w}/panes/1/unzoom`],
  ['PUT', `${w}/panes/1/rename`, { name: 't' }],
  ['PUT', `${w}/panes/1/rename`, {}],
  ['DELETE', `${w}/panes/2`],
  ['DELETE', '/api/windows/99/panes/2'],
  ['DELETE', `${w}/kill`],
  ['DELETE', '/api/windows/2'],
  ['DELETE', '/api/windows/99'],
  ['GET', '/api/projects/1/windows'],
];

describe('window routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('treat unusual bodies the same', async () => {
    const base = '/api/windows/3';
    const calls = [
      ...bodyVariants('POST', '/api/projects/1/windows'),
      ...bodyVariants('PUT', base),
      ...bodyVariants('POST', `${base}/launch-agent`),
      ...bodyVariants('POST', `${base}/respawn`),
      ...bodyVariants('PUT', `${base}/rename`),
      ...bodyVariants('POST', `${base}/panes`),
      ...bodyVariants('POST', `${base}/panes/1/send-keys`),
      ['POST', `${base}/respawn`] as Call,
      ['POST', `${base}/panes`] as Call,
      ['PUT', base] as Call,
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
