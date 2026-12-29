// The SessionStart hook of a CLI window as a hub takes it: the webhook's route and the activity monitor behind it, over the
// test's database. Nothing is written for the hook by hand.
import Fastify, { type FastifyInstance } from 'fastify';
import { chatWorkspaceName } from '../../../shared/resourceNames';
import type { SqliteDatabase } from '../../../shared/db/Database';
import webhookRoutes, { type WebhookRouteOptions } from '../../notifications/webhooks';
import { NotificationBus } from '../../notifications/NotificationBus';
import { AgentActivityMonitor } from '../../operations/AgentActivityMonitor';
import { CliConversationHooks } from '../../operations/CliConversationHooks';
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
  /** The hook saw that another `claude` started this one. */
  nested?: boolean;
  claudePid?: number;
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
  /** What the conversations of the same hub are given to settle with. */
  readonly starts: CliConversationHooks;
  private clock = Date.now();
  /** The chat workspace unless a test says otherwise; a pane's mux cannot be asked while `unasked` has it. */
  readonly workspaces = new Map<string, string>();
  readonly unasked = new Set<string>();
  /** Run after the mux was asked where a pane is. */
  located: (handle: string) => void = () => {};

  constructor(db: SqliteDatabase) {
    const sessions = new SqliteSessionRepository(db);
    const windows = new SqliteWindowRepository(db);
    const resolve = async (_server: string, handle: string): Promise<ResolvedWindow | null> => this.panes.get(handle) ?? null;
    const resolver = {
      getCached: (_server: string, handle: string) => this.panes.get(handle),
      warm: () => {}, invalidatePane: () => {}, resolveWindowByPaneHandle: resolve,
    } as unknown as PaneHandleResolver;
    this.starts = new CliConversationHooks({
      conversations: {
        holds: (windowId) => sessions.isCliWindow(windowId),
        isOpenOn: (serverName) => sessions.hasCliConversation(serverName),
        doubt: (serverName) => sessions.doubtCli(serverName),
      },
      locate: async (server, handle) => {
        if (this.unasked.has(handle)) throw new Error('the mux does not answer');
        const pane = await resolve(server, handle);
        const place = pane && { workspaces: [this.workspaces.get(handle) ?? chatWorkspaceName], ordinal: pane.ordinal, windowId: pane.windowId };
        this.located(handle);
        return place;
      },
      record: (windowId, started) => {
        const window = windows.findById(windowId)!;
        windows.updateClaudeSessionByPane(window.serverName, window.tmuxTarget, 1, started.sessionId, started.configDir, started.explicit);
      },
      warn: () => {},
    });
    const monitor = this.monitor = new AgentActivityMonitor(
      {} as never, windows, {} as never, new SqliteServerRepository(db, null), new NotificationBus(),
      undefined, undefined, resolver, undefined, undefined, undefined, this.starts,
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
        recordClaudeSessionHook: (serverName, paneId, sessionId, configDir, timestamp, explicit, claudePid) => (
          monitor.recordClaudeSessionHook(serverName, paneId, sessionId, configDir, timestamp, explicit, claudePid)),
        recordAgentActivity: (serverName, tmuxTarget, event, sessionId, claudeConfigDir, ordinal, explicit, hook) => (
          monitor.recordResolvedHookSignal(serverName, tmuxTarget, event, sessionId, claudeConfigDir, ordinal, explicit, hook)),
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
        claudeConfigDirExplicit: hooked.explicit ?? false, hookTimestamp: `${hooked.at ?? this.clock}000000`, claudeNested: hooked.nested, claudePid: hooked.claudePid,
      },
    });
    if (answer.statusCode !== 200) throw new Error(`The hook was refused: ${answer.body}`);
    // The pane is looked up after the answer.
    await new Promise((done) => setImmediate(done));
  }
}
