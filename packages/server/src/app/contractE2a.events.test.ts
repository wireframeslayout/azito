// What the notification, operations and hook routes answered before they moved onto the contract (#773). The snapshot is from that code.
import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import notificationRoutes from '../modules/notifications/routes';
import webhookRoutes, { type WebhookRouteOptions } from '../modules/notifications/webhooks';
import hooksRoutes from '../modules/tmux/routes/hooks';
import operationsRoutes from '../modules/operations/routes';
import { NotificationBus } from '../modules/notifications/NotificationBus';
import { SqliteAgentWatchRepository } from '../modules/notifications/SqliteAgentWatchRepository';
import { SqlitePushSubscriptionRepository } from '../modules/notifications/SqlitePushSubscriptionRepository';
import type { AgentActivityEntry, ActivityDiagnosticEntry } from '../modules/operations/AgentActivityMonitor';
import type { SupervisorEntry } from '../modules/supervisors/SupervisorRegistry';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const activity: AgentActivityEntry = {
  serverName: 'local', target: 'a:1', running: true, source: 'manual', operation: false, taskId: 1, label: 'l', labelSource: 'auto', taskTitle: 't',
  workerType: 'claude', windowType: 'w', paneTitle: 'p', paneCommand: 'c', projectId: 1, status: 'blocked', paneName: 'n', windowId: 2,
};
const diagnostic: ActivityDiagnosticEntry = {
  serverName: 'local', target: 'a:1', taskId: 1, state: 'working', decidedBy: 'tier0_supervisor', evidenceAt: 5, refinedBy: 'tier2_title', heldForStopHook: true,
  hook: { lastSignalAt: 1, lastEvent: 'start', matchedBy: 'windowSpec' }, mux: { status: 'working', decidedBy: 'title', at: 1 },
  sessionUpdate: { from: null, to: 's', at: 1, event: 'session' },
  probe: { status: 'idle', tailState: 'x', lastEntryTimestampMs: null, completedAt: 1, interruptedAt: null, snapshotAgeMs: 3 },
  lastTransition: { running: false, reason: 'completed', at: 1 },
};
const supervisor: SupervisorEntry = {
  serverName: 'local', target: 'b:1', taskId: null, unitId: null, pid: 1, childCommand: 'claude', connectedAt: 1, lastHeartbeatAt: 2,
  ready: true, bound: true, lastActivityFrameAt: 3, lastReportedState: 'active', lastReportedStatus: 'working', lastReportedDecidedBy: 'screen', muxPaneRef: null,
};
const win = { id: 2, serverName: 'local', tmuxTarget: 'a:1', projectId: 1, taskId: null, windowType: 'agent', workerType: 'claude', agentSessionId: null };

let app: FastifyInstance;
let db: SqliteDatabase;
let root: string;
afterEach(async () => {
  await app.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function build() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-events-'));
  db = openDatabase(path.join(root, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db.prepare("INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target) VALUES (2, 'project', 1, 'local', 'a:1')").run();
  app = Fastify();
  await app.register(notificationRoutes, {
    pushSubRepo: new SqlitePushSubscriptionRepository(db),
    agentWatchRepo: new SqliteAgentWatchRepository(db),
    pushService: { sendToAll: async () => ({ attempted: 1, sent: 1, failed: 0, pruned: 0 }) } as never,
    vapidKeys: { publicKey: 'pk' } as never,
    windowRepo: { findById: (id: number) => (id === 2 ? win : null) } as never,
  });
  await app.register(webhookRoutes, {
    taskRepo: { findById: (id: number) => (id === 1 ? { id, status: 'running' } : null) },
    verifyToken: (header: string | undefined) => header === 'Bearer hook',
    resolveServerName: (name: string) => name, recordAgentActivity: () => {}, releaseInteraction: () => {},
    recordInteractionSignal: (signal: { serverName: string }) => (signal.serverName === 'local' ? 1 : 0),
    recordSubagentSignal: async () => {},
    misao: { resolvePane: async (server: string) => (server === 'local' ? { windowId: 2, tmuxTarget: 'a:1', ordinal: 1 } : null), recordAgentActivity: () => {} },
  } as unknown as WebhookRouteOptions);
  await app.register(hooksRoutes, { notificationBus: new NotificationBus(), verifyToken: (header) => header === 'Bearer hook' });
  await app.register(operationsRoutes, {
    executeTaskUseCase: { getRunning: () => ({ 1: [{ taskId: 1, target: 'a:1', serverName: 'local' }] }) },
    agentActivityMonitor: { snapshot: () => [activity], diagnostics: () => [diagnostic] },
    supervisorRegistry: { snapshot: () => [supervisor] },
    windowRepo: { findByServerAndTarget: () => win, findAll: () => [win] },
  } as never);
}

const hook = { authorization: 'Bearer hook' };
const tmux = { serverName: 'local', sessionName: 's', windowName: 'w', windowIndex: 0, paneIndex: 1 };
const endpoint = 'https://fcm.googleapis.com/x';
const misaoPaneId = 'p_01J9Z8Y7X6W5V4T3S2R1Q0P9N8';

const CALLS: Call[] = [
  ['GET', '/api/notifications/vapid-public-key'],
  ['POST', '/api/notifications/test'],
  ['POST', '/api/notifications/subscribe', { endpoint, keys: { p256dh: 'p', auth: 'a' } }],
  ['POST', '/api/notifications/test'],
  ['DELETE', '/api/notifications/unsubscribe', { endpoint }],
  ['DELETE', '/api/notifications/unsubscribe', {}],
  ['DELETE', '/api/notifications/unsubscribe'],
  ['POST', '/api/agent-watches', { endpoint, serverName: 'local', target: 'a:1.1', label: 'l' }],
  ['POST', '/api/agent-watches', { endpoint, windowId: 2 }],
  ['POST', '/api/agent-watches', { endpoint, windowId: 9 }],
  ['POST', '/api/agent-watches', {}],
  ['GET', `/api/agent-watches?endpoint=${encodeURIComponent(endpoint)}`],
  ['GET', '/api/agent-watches'],
  ['DELETE', '/api/agent-watches', { endpoint, windowId: 2 }],
  ['DELETE', '/api/agent-watches', { endpoint, serverName: 'local', target: 'a:1' }],
  ['DELETE', '/api/agent-watches', {}],
  ['POST', '/api/webhooks/agent-done', { taskId: 1 }],
  ['POST', '/api/webhooks/agent-done', { taskId: 1 }, hook],
  ['POST', '/api/webhooks/agent-done', { taskId: 9 }, hook],
  ['POST', '/api/webhooks/agent-done', { server: 's' }, hook],
  ['POST', '/api/webhooks/agent-done', {}, hook],
  ['POST', '/api/webhooks/agent-done', undefined, hook],
  ['POST', '/api/webhooks/agent-subagent', { serverName: 'local', sessionId: '00000000-0000-0000-0000-000000000000', event: 'subagent', muxPaneRef: '%1' }, hook],
  ['POST', '/api/webhooks/agent-subagent', { serverName: 'local', sessionId: 'x', event: 'subagent' }, hook],
  ['POST', '/api/webhooks/agent-activity', { ...tmux, event: 'start', occurredAtMs: 'x' }, hook],
  ['POST', '/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId, event: 'stop' }, hook],
  ['POST', '/api/webhooks/agent-activity', { ...tmux, event: 'open' }, hook],
  ['POST', '/api/webhooks/agent-interaction', { ...tmux, event: 'open', contentDropped: 'too_large' }, hook],
  ['POST', '/api/webhooks/agent-interaction', { ...tmux, serverName: 'other', event: 'open' }, hook],
  ['POST', '/api/webhooks/agent-interaction', { serverName: 'local', misaoPaneId, event: 'open', toolUseId: 1 }, hook],
  ['POST', '/api/webhooks/agent-interaction', { serverName: 'other', misaoPaneId, event: 'open' }, hook],
  ['POST', '/api/webhooks/agent-interaction', { ...tmux, event: 'close' }, hook],
  ['POST', '/api/hooks/tmux?event=after-select-pane&server=local'],
  ['POST', '/api/hooks/tmux?event=after-select-pane&server=local', undefined, hook],
  ['POST', '/api/hooks/tmux?event=window-linked&server=local&session=_azito_1', undefined, hook],
  ['POST', '/api/hooks/tmux?event=nope&server=local', undefined, hook],
  ['GET', '/api/operations'],
  ['GET', '/api/agent-activity'],
  ['GET', '/api/debug/activity'],
];

describe('notification, hook and operations routes', () => {
  it('answer as recorded', async () => {
    await build();
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('treats unusual bodies the same, for an accepted and a refused hook', async () => {
    await build();
    const calls = [
      ...bodyVariants('POST', '/api/notifications/subscribe'),
      ...bodyVariants('POST', '/api/webhooks/agent-activity', hook),
      ...bodyVariants('POST', '/api/webhooks/agent-activity'),
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
