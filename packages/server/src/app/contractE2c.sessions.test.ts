// What the mux session and browser routes answered before they moved onto the contract (#775). The snapshot is from that
// code. The mux and the browser are stubs: every answer reads the same on every OS.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import sessionsRoutes, { type SessionsRouteOptions } from '../modules/tmux/routes/sessions';
import browserRoutes from '../modules/browser/routes';
import devtoolsRoutes from '../modules/browser/devtools';
import { KeyedMutex } from '../shared/keyedMutex';
import { mapAppError } from './mapAppError';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const ok = { code: 0, stdout: 'out', stderr: '' };
const sessions = [{ name: 's', windowCount: 1, attached: false, created: 1, windows: [{ index: 0, name: 'w', active: true, activity: 2, panes: [{ index: 0, ordinal: 1, command: 'bash', title: 't', width: 80, height: 24, active: true, pid: 3, handle: '%1', commandKnown: true }] }] }];
const ref = { kind: 'tmux', workspace: 's', window: 'w' };
const mux = {
  listSessions: async () => sessions, cleanupLinkedSessions: async () => 0,
  createSession: async (_s: unknown, name: string) => ({ result: name === 'bad' ? { code: 1, stdout: '', stderr: 'duplicate session: bad' } : ok, windowName: 'w-1' }),
  createWindow: async () => ({ result: ok, windowName: 'w-1' }), splitPane: async () => ok, resolveRef: async () => ref,
  killSession: async (_s: unknown, name: string) => (name === 'bad' ? { code: 1, stdout: '', stderr: 'boom' } : ok),
  getWindowIdentity: async () => ({ sessionName: 's', windowName: 'w', windowIndex: 0 }), closeWindow: async () => ok, killPane: async () => ok,
  renameSession: async () => ok, renameWindow: async () => ok, renamePane: async () => ok, capturePane: async () => ok, sendKeys: async () => ok,
  zoomPane: async () => ok, unzoomPane: async () => ok, getPaneHandle: async () => '%1', listPanes: async () => [],
  openWorkspace: async (_s: unknown, name: string) => ({ ref: { ...ref, workspace: name }, result: ok, windowName: 'w-1' }),
  openWindow: async (_s: unknown, workspace: string) => ({ ref: { ...ref, workspace }, result: ok, windowName: 'w-2' }),
  renameWorkspace: async () => {}, closeWorkspace: async () => ok, focusWindow: async () => {}, openPaneInWindow: async () => {},
  splitPaneByHandle: async () => ({ result: ok }), captureScreen: async () => ({ stdout: 'screen' }), sendKeysToHandle: async () => {},
  zoomPaneByHandle: async () => ok, unzoomPaneByHandle: async () => ok, setPaneTitle: async () => ok, killPaneByHandle: async () => ok,
  resolvePane: async () => '%1', listWindowPanes: async () => [{ index: 0, handle: '%1' }],
};
const server = { name: 'local', type: 'local', defaultMux: 'tmux', muxRuntime: 'system', isolationIntent: false, hostProfile: { platform: 'linux', arch: 'x64' } };
const status = { ok: true, reasons: [], memAvailablePercent: 50, loadPerCore: 0.1, memAvailablePercentMin: 10, loadPerCoreMax: 2, skipped: { reason: 'timeout' } };

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  const defaultHandler = app.errorHandler;
  app.setErrorHandler((err, request, reply) => {
    const mapped = mapAppError(err);
    if (mapped) return reply.status(mapped.status).send(mapped.body);
    return defaultHandler.call(app, err, request, reply);
  });
  app.addHook('onRequest', async (request) => { request.principal = { class: 'operator' }; });
  const serverRepo = { findByName: (name: string) => (name === 'local' ? server : null) };
  await app.register(sessionsRoutes, {
    serverRepo, tmux: mux, uiToken: 'u', serverIsolationMutex: new KeyedMutex(), buildSecondaryWindowEnv: () => ({}),
    resourceGuard: { check: async () => status },
    windowRepo: { findByServerAndRef: () => undefined, findByServerAndTarget: () => undefined, findByServerAndSession: () => [], now: () => 't', remove: () => {}, removeByServerAndTarget: () => 0 },
  } as unknown as SessionsRouteOptions);
  const manager = { getStatus: () => ({ running: false, clientCount: 0, pages: [] }), stop: async () => {}, keepalive: () => {}, closeGroup: async () => {}, getOrCreate: async () => null };
  await app.register(browserRoutes, { browserSessionManager: manager, serverRepo, browserGroupRepo: { recordOwner: () => {}, callerRun: () => null, findOwnerTaskId: () => 1, remove: () => {} }, auditLogService: { record: () => {} } } as never);
  await app.register(devtoolsRoutes, { serverRepo, browserSessionManager: manager, devtoolsToken: { issueSegment: () => '~t' } } as never);
});
afterAll(() => app.close());

const s = '/api/servers/local';
const w = `${s}/mux/windows/${encodeURIComponent('tmux:s:w')}`;
const CALLS: Call[] = [
  ['GET', `${s}/sessions`], ['GET', `${s}/sessions?detail=1`], ['GET', '/api/servers/none/sessions'],
  ['POST', `${s}/sessions`, { name: 'n', command: 'c', windowName: 'w' }], ['POST', `${s}/sessions`, { name: 'bad' }],
  ['POST', `${s}/sessions`, {}], ['POST', `${s}/sessions`, { name: 'n', nope: 1 }], ['POST', `${s}/sessions`, { name: 5 }],
  ['POST', `${s}/sessions/s/windows`, { name: 'w', force: true }], ['POST', `${s}/sessions/s/windows`],
  ['POST', `${s}/sessions/s/windows/w/panes`, { direction: 'h' }], ['POST', `${s}/sessions/s/windows/w/panes`, { x: 1 }],
  ['PUT', `${s}/sessions/s/rename`, { name: 'n' }], ['PUT', `${s}/sessions/s/rename`, {}],
  ['PUT', `${s}/windows/s%3Aw/rename`, { name: 'n' }], ['PUT', `${s}/windows/s%3Aw/rename`, {}],
  ['PUT', `${s}/panes/s%3Aw.0/rename`, { title: 'n' }], ['PUT', `${s}/panes/s%3Aw.0/rename`, {}],
  ['GET', `${s}/panes/s%3Aw.0/capture?start=1&end=2`], ['GET', `${s}/panes/s%3Aw.0/capture?history=10`],
  ['POST', `${s}/panes/s%3Aw.0/send-keys`, { keys: ['a'] }], ['POST', `${s}/panes/s%3Aw.0/send-keys`, {}],
  ['POST', `${s}/panes/s%3Aw.0/zoom`], ['POST', `${s}/panes/s%3Aw.0/unzoom`],
  ['DELETE', `${s}/panes/s%3Aw.0`], ['DELETE', `${s}/windows/s%3Aw`],
  ['POST', `${w}/kill`], ['PUT', `${w}/rename`, { name: 'n' }], ['POST', `${w}/panes`, { ordinal: 1, direction: 'v' }], ['POST', `${w}/panes`, { z: 1 }],
  ['POST', `${w}/panes/open`, { command: 'c' }], ['POST', `${w}/panes/open`, { command: ' ' }], ['POST', `${w}/panes/open`],
  ['GET', `${w}/panes/1/capture?history=5`], ['POST', `${w}/panes/1/send-keys`, { keys: ['a'] }], ['POST', `${w}/panes/1/send-keys`, {}],
  ['POST', `${w}/panes/1/zoom`], ['POST', `${w}/panes/1/unzoom`], ['PUT', `${w}/panes/1/rename`, { name: 'n' }], ['PUT', `${w}/panes/1/rename`, {}],
  ['DELETE', `${w}/panes/1?handle=%251`],
  ['POST', `${s}/mux/focus`, { ref: 'tmux:s:w' }], ['POST', `${s}/mux/focus`, {}],
  ['POST', `${s}/mux/workspaces`, { name: 'n', windowName: 'w' }], ['POST', `${s}/mux/workspaces`, {}], ['POST', `${s}/mux/workspaces`, { name: 'n', kind: 'zz' }],
  ['POST', `${s}/mux/workspaces`, { name: 'n', launch: { command: 'c' } }], ['POST', `${s}/mux/workspaces`, { name: 'n', launch: 1 }],
  ['POST', `${s}/mux/workspaces/s/windows`, { name: 'w' }], ['POST', `${s}/mux/workspaces/s/windows`, { nope: 1 }],
  ['PUT', `${s}/mux/workspaces/s/rename`, { name: 'n' }], ['PUT', `${s}/mux/workspaces/s/rename`, {}], ['PUT', `${s}/mux/workspaces/s/rename`, { name: 'n', kind: 'zz' }],
  ['DELETE', `${s}/mux/workspaces/s`], ['DELETE', `${s}/mux/workspaces/s?kind=zz`],
  ['DELETE', `${s}/sessions/s`], ['DELETE', `${s}/sessions/bad`],
  ['GET', '/api/browser/status?server=local'], ['GET', '/api/browser/status'],
  ['POST', '/api/browser/stop?server=local'], ['POST', '/api/browser/stop'],
  ['POST', '/api/browser/keepalive', { server: 'local', groups: ['g'] }], ['POST', '/api/browser/keepalive', { server: 'local', groups: 'g' }], ['POST', '/api/browser/keepalive'],
  ['POST', '/api/browser/open', {}], ['POST', '/api/browser/open', { server: 'none' }],
  ['POST', '/api/browser/close-group', { server: 'local', group: 'g' }], ['POST', '/api/browser/close-group', { server: 'local' }],
  ['GET', '/api/browser/devtools'], ['GET', '/api/browser/devtools?server=local&page=p'],
  ['GET', '/devtools-fe/x'], ['GET', '/devtools-fe/@abc/'],
];

describe('mux session and browser routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('treat unusual bodies the same', async () => {
    const calls = [
      ...bodyVariants('POST', `${s}/sessions`),
      ...bodyVariants('POST', `${w}/panes/open`),
      ...bodyVariants('POST', `${w}/panes`),
      ...bodyVariants('POST', '/api/browser/keepalive'),
      ...bodyVariants('POST', '/api/browser/open'),
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
