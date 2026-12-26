// The SessionStart hook of a CLI window as a hub takes it: the webhook's route and the activity monitor behind it, over the
// test's database. Nothing is written for the hook by hand.
import Fastify, { type FastifyInstance } from 'fastify';
import type { SqliteDatabase } from '../../../shared/db/Database';
import webhookRoutes, { type WebhookRouteOptions } from '../../notifications/webhooks';
import { NotificationBus } from '../../notifications/NotificationBus';
import { AgentActivityMonitor } from '../../operations/AgentActivityMonitor';
import type { PaneHandleResolver, ResolvedWindow } from '../../operations/PaneHandleResolver';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { SqliteSessionRepository } from '../SqliteSessionRepository';

export interface HookedSession {
  sessionId: string;
  configDir: string;
  explicit?: boolean;
  /** When the hook ran, in milliseconds; later than the one before when not given. */
  at?: number;
}

/** A pane as the hook of a tmux or a misao pane names it. */
export type HookedPane =
  | { mux: 'tmux'; serverName: string; sessionName: string; windowName: string; paneHandle: string; paneIndex?: number }
  | { mux: 'misao'; serverName: string; paneHandle: string };

export const MISAO_PANES = ['p_0123456789ABCDEFGHJKMNPQRS', 'p_0123456789ABCDEFGHJKMNPQRT'];

/** One hub's hook side: `panes` is what its muxes know, by pane handle (a test adds and removes). */
export class HookHub {
  readonly panes = new Map<string, ResolvedWindow>();
  private readonly app: FastifyInstance = Fastify();
  private readonly ready: Promise<unknown>;
  private readonly monitor: AgentActivityMonitor;
  private clock = Date.now();

  constructor(db: SqliteDatabase) {
    const sessions = new SqliteSessionRepository(db);
    const resolve = async (_server: string, handle: string): Promise<ResolvedWindow | null> => this.panes.get(handle) ?? null;
    const resolver = {
      getCached: (_server: string, handle: string) => this.panes.get(handle),
      warm: () => {}, invalidatePane: () => {}, resolveWindowByPaneHandle: resolve,
    } as unknown as PaneHandleResolver;
    const monitor = this.monitor = new AgentActivityMonitor(
      {} as never, new SqliteWindowRepository(db), {} as never, new SqliteServerRepository(db, null), new NotificationBus(),
      undefined, undefined, resolver, undefined, undefined, undefined,
      { holds: (windowId) => sessions.isCliWindow(windowId), isOpenOn: (serverName) => sessions.hasCliConversation(serverName) },
    );
    // The hub looks at its machines after a signal: there are none here.
    Object.assign(monitor, { requestTick: () => {} });
    const options: WebhookRouteOptions = {
      taskRepo: { findById: () => undefined } as never,
      verifyToken: () => true,
      resolveServerName: (name) => name,
      recordAgentActivity: (signal) => monitor.recordHookSignal(signal),
      recordInteractionSignal: () => 0,
      releaseInteraction: () => {},
      recordSubagentSignal: async () => {},
      misao: {
        resolvePane: resolve,
        recordClaudeSessionHook: (serverName, paneId, sessionId, configDir, timestamp, explicit) => (
          monitor.recordClaudeSessionHook(serverName, paneId, sessionId, configDir, timestamp, explicit)),
        recordAgentActivity: (serverName, tmuxTarget, event, sessionId, claudeConfigDir, ordinal, explicit) => (
          monitor.recordResolvedHookSignal(serverName, tmuxTarget, event, sessionId, claudeConfigDir, ordinal, explicit)),
      },
    };
    this.ready = Promise.resolve(this.app.register(webhookRoutes, options));
  }

  /** As a hub that stops: nothing is written after it. */
  stop(): void {
    this.monitor.stop();
  }

  async sessionStart(pane: HookedPane, hooked: HookedSession): Promise<void> {
    await this.ready;
    const named = pane.mux === 'tmux'
      ? { sessionName: pane.sessionName, windowName: pane.windowName, windowIndex: 1, paneIndex: pane.paneIndex ?? 0, muxPaneRef: pane.paneHandle }
      : { misaoPaneId: pane.paneHandle };
    this.clock = Math.max(this.clock + 1, Date.now());
    const answer = await this.app.inject({
      method: 'POST', url: '/api/webhooks/agent-activity',
      payload: {
        serverName: pane.serverName, ...named, event: 'session', sessionId: hooked.sessionId, claudeConfigDir: hooked.configDir,
        claudeConfigDirExplicit: hooked.explicit ?? false, hookTimestamp: `${hooked.at ?? this.clock}000000`,
      },
    });
    if (answer.statusCode !== 200) throw new Error(`The hook was refused: ${answer.body}`);
    // The pane is looked up after the answer.
    await new Promise((done) => setImmediate(done));
  }
}
