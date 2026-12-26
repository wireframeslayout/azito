// What a SessionStart hook says of the CLI in a chat conversation's window: which conversation it is in and the folder it is
// kept in. Going back to the chat rests on it, so it is written only when it is known whose it is.
import { asPaneHandle } from '@azito/shared';
import type { ResolvedWindow } from './PaneHandleResolver';

/** The conversations open in a CLI window. */
export interface CliConversations {
  holds(windowId: number): boolean;
  /** Whether one is open, or being opened, on this server. */
  isOpenOn(serverName: string): boolean;
}

export interface SessionStart {
  serverName: string;
  paneHandle: string;
  sessionId: string;
  configDir: string;
  explicit: boolean;
  /** When the hook ran, by the clock of the machine of the pane (nanoseconds). */
  timestamp: string;
}

export interface CliConversationHooksDeps {
  conversations: CliConversations;
  resolvePane(serverName: string, paneHandle: string): Promise<ResolvedWindow | null>;
  record(windowId: number, started: SessionStart): void;
  warn(message: string): void;
}

/** How long, and how often, a pane that is not found in a conversation's window yet is looked for. */
const WAIT_MS = 15_000;
const RETRY_MS = 1_000;

export class CliConversationHooks {
  /** The newest start waiting for its pane, by pane. */
  private readonly pending = new Map<string, string>();
  /** The newest start written, by window. */
  private readonly written = new Map<number, bigint>();

  constructor(private readonly deps: CliConversationHooksDeps) {}

  /** What is still being looked for is dropped: the database may close. */
  stop(): void {
    this.pending.clear();
  }

  offer(started: SessionStart): void {
    if (!this.deps.conversations.isOpenOn(started.serverName)) return;
    const key = `${started.serverName}::${started.paneHandle}`;
    const waiting = this.pending.get(key);
    if (waiting !== undefined && BigInt(started.timestamp) <= BigInt(waiting)) return;
    this.pending.set(key, started.timestamp);
    void this.take(key, started, Date.now() + WAIT_MS);
  }

  /**
   * Only the first pane of a conversation's window speaks for it. A pane or a window that is not known yet is looked for
   * again; one that stays unknown writes nothing (a window made again has other panes, so an earlier one's late word ends here).
   */
  private async take(key: string, started: SessionStart, until: number): Promise<void> {
    if (this.pending.get(key) !== started.timestamp) return;
    let found: ResolvedWindow | null = null;
    try {
      found = await this.deps.resolvePane(started.serverName, asPaneHandle(started.paneHandle));
    } catch (err) {
      this.deps.warn(`[agent-activity] pane resolution failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (this.pending.get(key) !== started.timestamp) return;
    if (found && this.deps.conversations.holds(found.windowId)) {
      this.pending.delete(key);
      if (found.ordinal === 1) this.write(found.windowId, started);
      return;
    }
    if (Date.now() < until) setTimeout(() => { void this.take(key, started, until); }, RETRY_MS).unref();
    else this.pending.delete(key);
  }

  /**
   * A start older than the one written is one that arrived late. Both times are of one machine (a window is on one). No
   * allowance is made for a clock set back: a late one and a newer one of a clock that jumped look alike, and the jump has to be
   * longer than the time between two starts of a window to matter.
   */
  private write(windowId: number, started: SessionStart): void {
    const at = BigInt(started.timestamp);
    const last = this.written.get(windowId);
    if (last !== undefined && at <= last) {
      this.deps.warn(`[agent-activity] a session start of window ${windowId} older than the recorded one was ignored`);
      return;
    }
    this.written.set(windowId, at);
    this.deps.record(windowId, started);
  }
}
