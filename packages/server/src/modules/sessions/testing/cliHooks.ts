// The SessionStart hook of a CLI window as a hub takes it: the webhook's route and the activity monitor behind it, over the
// test's database. Nothing is written for the hook by hand.
import Fastify from 'fastify';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { asPaneHandle } from '@azito/shared';
import webhookRoutes, { type WebhookRouteOptions } from '../../notifications/webhooks';
import { NotificationBus } from '../../notifications/NotificationBus';
import { AgentActivityMonitor } from '../../operations/AgentActivityMonitor';
import type { ResolvedWindow } from '../../operations/PaneHandleResolver';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { SqliteSessionRepository } from '../SqliteSessionRepository';

export interface HookedSession {
  sessionId: string;
  configDir: string;
  explicit?: boolean;
}

/** `misaoWindow`: what the pane a misao hook names resolves to. */
export async function postSessionHook(
  db: SqliteDatabase,
  where: { serverName: string } & ({ sessionName: string; windowName: string } | { misaoPaneId: string; misaoWindow: ResolvedWindow }),
  hooked: HookedSession,
): Promise<void> {
  const windowRepo = new SqliteWindowRepository(db);
  const sessions = new SqliteSessionRepository(db);
  const monitor = new AgentActivityMonitor(
    {} as never, windowRepo, {} as never, new SqliteServerRepository(db, null), new NotificationBus(),
    undefined, undefined, undefined, undefined, undefined, undefined, (windowId) => sessions.isCliWindow(windowId),
  );
  // The hub looks at its machines after a signal: there are none here.
  Object.assign(monitor, { requestTick: () => {} });
  const resolved = 'misaoWindow' in where ? where.misaoWindow : null;
  const options: WebhookRouteOptions = {
    taskRepo: { findById: () => undefined } as never,
    verifyToken: () => true,
    resolveServerName: (name) => name,
    recordAgentActivity: (signal) => monitor.recordHookSignal(signal),
    recordInteractionSignal: () => 0,
    releaseInteraction: () => {},
    recordSubagentSignal: async () => {},
    misao: {
      resolvePane: async (_server, paneId) => (resolved && asPaneHandle(paneId) ? resolved : null),
      recordAgentActivity: (serverName, tmuxTarget, event, sessionId, claudeConfigDir, ordinal, explicit) => (
        monitor.recordResolvedHookSignal(serverName, tmuxTarget, event, sessionId, claudeConfigDir, ordinal, explicit)),
    },
  };
  const app = Fastify();
  await app.register(webhookRoutes, options);
  const window = 'windowName' in where
    ? { sessionName: where.sessionName, windowName: where.windowName, windowIndex: 1, paneIndex: 0 }
    : { misaoPaneId: where.misaoPaneId };
  const answer = await app.inject({
    method: 'POST', url: '/api/webhooks/agent-activity',
    payload: {
      serverName: where.serverName, ...window, event: 'session', sessionId: hooked.sessionId, claudeConfigDir: hooked.configDir,
      claudeConfigDirExplicit: hooked.explicit ?? false, hookTimestamp: `${Date.now()}000000`,
    },
  });
  await app.close();
  if (answer.statusCode !== 200) throw new Error(`The hook was refused: ${answer.body}`);
}
