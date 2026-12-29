// What a SessionStart hook says of the CLI in a chat conversation's window: which conversation it is in and the folder it is
// kept in. Going back to the chat rests on it, so it is written only when it is known whose it is, and a start that may be
// a conversation's and is not placed leaves the conversation not known (the user is asked), never as it was.
import { asPaneHandle } from '@azito/shared';
import { chatWorkspaceName } from '../../shared/resourceNames';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { IServerRepository } from '../servers/Server';
import type { IWindowRepository } from '../windows/Window';

/** The conversations open in a CLI window. */
export interface CliConversations {
  holds(windowId: number): boolean;
  /** Whether one is open, or being opened, on this server. */
  isOpenOn(serverName: string): boolean;
  /** Which conversation the CLIs of this server are in is no longer taken as known, until a start says it again. */
  doubt(serverName: string): void;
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

/** Where a pane is; `windowId`: null when no window is written down for it. */
export interface PanePlace {
  workspaces: string[];
  ordinal: number;
  windowId: number | null;
}

export interface CliConversationHooksDeps {
  conversations: CliConversations;
  /** Asked of the mux each time; null when the mux has no such pane. Rejects when it cannot be asked. */
  locate(serverName: string, paneHandle: string): Promise<PanePlace | null>;
  record(windowId: number, started: SessionStart): void;
  warn(message: string): void;
}

/** `locate` over the muxes and the windows written down. */
export function panePlaces(
  muxDriverRegistry: MuxDriverRegistry, serverRepo: IServerRepository, windowRepo: IWindowRepository,
): CliConversationHooksDeps['locate'] {
  return async (serverName, paneHandle) => {
    const server = serverRepo.findByName(serverName);
    if (!server) return null;
    const location = await muxDriverRegistry.resolve(server).locatePane(server, asPaneHandle(paneHandle));
    if (location.status === 'unknown') throw new Error(`${serverName} could not say where pane ${paneHandle} is`);
    if (location.status === 'absent') return null;
    return {
      workspaces: [location.ref.workspace, ...(location.workspaces ?? [])],
      ordinal: location.ordinal,
      windowId: windowRepo.findByServerAndRef(serverName, location.ref)?.id ?? null,
    };
  };
}

/** How long, and how often, a pane that is not found in a conversation's window yet is looked for. */
const WAIT_MS = 15_000;
const RETRY_MS = 1_000;

/** `dealt`: written, or not a conversation's. `elsewhere`: a window of the chats that holds none (yet). `unplaced`: not known. */
type Outcome = 'dealt' | 'elsewhere' | 'unplaced';

export class CliConversationHooks {
  /** The newest start waiting for its pane, by pane. */
  private readonly pending = new Map<string, SessionStart>();
  /**
   * The newest start written, by window. Held in memory only: after a restart of the hub an earlier start could be taken,
   * which needs a hook (sent once, given up after seconds) to arrive across that restart.
   */
  private readonly written = new Map<number, bigint>();
  /** Counts the windows made again; `remadeAt` says when each last was. */
  private remakes = 0;
  private readonly remadeAt = new Map<number, number>();

  constructor(private readonly deps: CliConversationHooksDeps) {}

  /** Whether a conversation is open in this window: nothing else writes what its CLI is in. */
  holds(windowId: number): boolean {
    return this.deps.conversations.holds(windowId);
  }

  /**
   * A window is being, or has just been, made again: what a lookup begun before this finds may be of the panes it had. Such a
   * lookup writes nothing and is made again.
   */
  remade(windowId: number): void {
    this.remadeAt.set(windowId, ++this.remakes);
  }

  /** What is still being looked for is dropped: the database may close. */
  stop(): void {
    this.pending.clear();
  }

  offer(started: SessionStart): void {
    if (!this.deps.conversations.isOpenOn(started.serverName)) return;
    const key = `${started.serverName}::${started.paneHandle}`;
    const waiting = this.pending.get(key);
    if (waiting && BigInt(started.timestamp) <= BigInt(waiting.timestamp)) return;
    this.pending.set(key, started);
    void this.take(key, started, Date.now() + WAIT_MS);
  }

  /**
   * Looks now for the panes still waited for, before something rests on what is recorded. False when one of this server
   * stays unplaced: it may be a conversation's.
   */
  async settle(serverName: string): Promise<boolean> {
    const waiting = [...this.pending].filter(([, started]) => started.serverName === serverName);
    const outcomes = await Promise.all(waiting.map(([key, started]) => this.attempt(key, started)));
    return !outcomes.includes('unplaced');
  }

  private async take(key: string, started: SessionStart, until: number): Promise<void> {
    const outcome = await this.attempt(key, started);
    if (this.pending.get(key) !== started) return;
    if (Date.now() < until) {
      setTimeout(() => { if (this.pending.get(key) === started) void this.take(key, started, until); }, RETRY_MS).unref();
      return;
    }
    this.pending.delete(key);
    if (outcome === 'unplaced') {
      this.deps.warn(`[agent-activity] a session start on ${started.serverName} could not be placed: the CLI's conversation is taken as not known`);
      this.deps.conversations.doubt(started.serverName);
    }
  }

  /**
   * Only the first pane of a conversation's window speaks for it. The pane is asked for again right before writing: a window
   * made again meanwhile has other panes, and an earlier one's late word ends there.
   */
  private async attempt(key: string, started: SessionStart): Promise<Outcome> {
    const before = this.remakes;
    const place = await this.locate(started);
    if (this.pending.get(key) !== started) return 'dealt';
    if (place === null) return 'unplaced';
    // A window the user made may hold a conversation too (moved from the terminal), in whatever workspace it is.
    if (place.windowId === null || !this.deps.conversations.holds(place.windowId)) {
      if (!place.workspaces.includes(chatWorkspaceName)) return this.done(key);
      return place.windowId === null ? 'unplaced' : 'elsewhere';
    }
    const still = await this.locate(started);
    if (this.pending.get(key) !== started) return 'dealt';
    if (still?.windowId !== place.windowId || still.ordinal !== place.ordinal) return 'unplaced';
    // Looked at here, with nothing awaited before the write.
    if ((this.remadeAt.get(place.windowId) ?? 0) > before || !this.deps.conversations.holds(place.windowId)) return 'unplaced';
    if (place.ordinal === 1) this.write(place.windowId, started);
    return this.done(key);
  }

  private done(key: string): Outcome {
    this.pending.delete(key);
    return 'dealt';
  }

  private async locate(started: SessionStart): Promise<PanePlace | null> {
    try {
      return await this.deps.locate(started.serverName, started.paneHandle);
    } catch (err) {
      this.deps.warn(`[agent-activity] pane resolution failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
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
      if (at < last) this.deps.warn(`[agent-activity] a session start of window ${windowId} older than the recorded one was ignored`);
      return;
    }
    this.written.set(windowId, at);
    this.deps.record(windowId, started);
  }
}
