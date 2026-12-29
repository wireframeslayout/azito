import type { ConversationMessage, NotifiedVia } from './ConversationMessage';
import type { Conversations } from './Conversations';
import type { SqliteMessageRepository } from './SqliteMessageRepository';

/** What became of one attempt to deliver a notice to its conversation. */
export type CarryOutcome =
  /** `terminal`: handed to a terminal harness (Claude Code's messaging socket or `codex queue`; watched for 60 s if unread). */
  | { outcome: 'delivered'; terminal?: boolean }
  /** The conversation cannot take it now; try the same message again later. */
  | { outcome: 'later'; reason: string }
  /** It will not become possible by trying again. */
  | { outcome: 'failed'; reason: string };

/** The ledger write a carrier makes before putting a notice where its conversation will see it. */
export interface CarryContext {
  /** Records `notified` and how it was handed over; false when that could not be recorded (nothing may be written then). */
  commit(via: NotifiedVia): boolean;
}

export interface NoticeCarrier {
  carry(message: ConversationMessage, context?: CarryContext): Promise<CarryOutcome>;
}

/** The SQLite `datetime('now')` form (UTC, `YYYY-MM-DD HH:MM:SS`) as epoch milliseconds; null when unreadable. */
export function parseDbTime(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(value);
  if (!match) return null;
  const millis = match[7] === undefined ? 0 : Math.round(Number(`0.${match[7]}`) * 1000);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]), millis);
}

/** After `later`, the same target is not tried again before this long; whatever happens in between waits for the next try. */
export const LATER_RETRY_MS = 5000;
/** How often the ledger is looked at when nothing else prompts it. */
export const DISPATCH_INTERVAL_MS = 30_000;
/** A message delivered to a terminal conversation and still unread after this long gets reason `unread_in_terminal`. */
export const UNREAD_IN_TERMINAL_MS = 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface MessageDispatcherDeps {
  repo: SqliteMessageRepository;
  conversations: Conversations;
  carrier: NoticeCarrier;
  /** Only IDs and numbers reach the log (never a message's text or a conversation's name). */
  warn(message: string): void;
  now?: () => number;
  retryMs?: number;
  intervalMs?: number;
  /** True while nothing may be started or sent (an upgrade not confirmed); the run is skipped. */
  isBlocked?: () => boolean;
}

interface TargetRun {
  again: boolean;
  run: Promise<void>;
}

/**
 * Delivers pending messages as notices to their conversations. Each target has its own run and its own "again": a slow
 * or stuck conversation does not hold the others, while one conversation's messages stay in order. A target that
 * answered `later` keeps a wake for its retry time, except for a permanent refusal (`terminal_not_supported`) and a window
 * with no wake path (`no_wake_path`, which waits for the agent to read it, and is tried again only when a wake path appears),
 * which are not retried by a timer. While pending messages remain for a target it is either running or has a wake scheduled.
 */
export class MessageDispatcher {
  private readonly targets = new Map<number, TargetRun>();
  private readonly retryAfter = new Map<number, number>();
  private readonly wakeTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private unreadTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly retryMs: number;
  private stopped = false;

  constructor(private readonly deps: MessageDispatcherDeps) {
    this.retryMs = deps.retryMs ?? LATER_RETRY_MS;
  }

  /** A conversation changed (a turn ended, a question was answered, it came back from the CLI...). Look only if it has pending messages. */
  conversationChanged(sessionId: number): void {
    if (this.stopped) return;
    const target = this.deps.conversations.resolveSession(sessionId);
    if (!target || !this.deps.repo.hasPendingFor(target.number)) return;
    const at = this.retryAfter.get(target.number);
    if (at !== undefined && at > this.now()) {
      this.scheduleWake(target.number, at);
      return;
    }
    void this.kick();
  }

  kick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    let pending: ConversationMessage[];
    let now: number;
    try {
      if (this.deps.isBlocked?.()) return Promise.resolve();
      now = this.now();
      for (const [number, at] of this.retryAfter) if (at <= now) this.retryAfter.delete(number);
      const deliverable = new Map<number, boolean>();
      pending = this.deps.repo.pending().filter((message) => this.mayDeliver(message, deliverable));
    } catch (err) {
      this.warnDispatchError(err);
      return Promise.resolve();
    }
    this.rescheduleUnread();
    const numbers = new Set<number>();
    for (const message of pending) numbers.add(message.toNumber);
    const runs: Promise<void>[] = [];
    for (const number of numbers) {
      const current = this.targets.get(number);
      if (current) {
        current.again = true;
        runs.push(current.run);
        continue;
      }
      const at = this.retryAfter.get(number);
      if (at !== undefined && at > now) {
        this.scheduleWake(number, at);
        continue;
      }
      this.startTarget(number, runs);
    }
    return runs.length === 0 ? Promise.resolve() : Promise.all(runs).then(() => undefined);
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => { void this.kick(); }, this.deps.intervalMs ?? DISPATCH_INTERVAL_MS);
    this.timer.unref?.();
    void this.kick();
    this.rescheduleUnread();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.unreadTimer) clearTimeout(this.unreadTimer);
    this.unreadTimer = null;
    for (const timer of this.wakeTimers.values()) clearTimeout(timer);
    this.wakeTimers.clear();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private startTarget(number: number, runs: Promise<void>[]): void {
    this.clearWake(number);
    const state: TargetRun = { again: false, run: Promise.resolve() };
    state.run = Promise.resolve().then(async () => {
      try {
        for (;;) {
          await this.drainTarget(number, state);
          if (this.stopped || !state.again) break;
          // A `later` wait is kept: its wake timer looks again when the wait is over.
          if (this.retryAfter.has(number)) break;
        }
      } catch (err) {
        this.warnDispatchError(err);
        if (!this.stopped) this.retryAfter.set(number, this.now() + this.retryMs);
      } finally {
        if (this.targets.get(number) === state) this.targets.delete(number);
        if (!this.stopped) {
          const at = this.retryAfter.get(number);
          if (at !== undefined) this.scheduleWake(number, at);
          else if (state.again) void this.kick();
        }
      }
    });
    this.targets.set(number, state);
    runs.push(state.run);
  }

  private scheduleWake(number: number, at: number): void {
    if (this.stopped || this.wakeTimers.has(number)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    timer = setTimeout(() => {
      if (this.wakeTimers.get(number) !== timer) return;
      this.wakeTimers.delete(number);
      if (this.stopped) return;
      // A timer may fire just before the clock reaches `at`: look again rather than drop the wake.
      if (this.now() < at) {
        this.scheduleWake(number, at);
        return;
      }
      void this.kick();
    }, Math.max(0, at - this.now()));
    timer.unref?.();
    this.wakeTimers.set(number, timer);
  }

  private clearWake(number: number): void {
    const timer = this.wakeTimers.get(number);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.wakeTimers.delete(number);
  }

  private async drainTarget(number: number, state: TargetRun): Promise<void> {
    for (;;) {
      state.again = false;
      // Read what is pending when the run starts: a message written after `kick` but before this microtask runs must
      // be part of the same pass, in order with the rest.
      const deliverable = new Map<number, boolean>();
      const messages = this.deps.repo.pending().filter((message) => message.toNumber === number && this.mayDeliver(message, deliverable));
      for (const message of messages) {
        if (this.stopped) return;
        // It may have been read (or otherwise settled) since the ledger was looked at.
        if (this.deps.repo.findById(message.id)?.state !== 'pending') continue;
        let committed = false;
        const context: CarryContext = {
          commit: (via) => {
            if (committed) return true;
            try {
              const changed = this.deps.repo.markNotified(message.id, via);
              if (changed === true) {
                committed = true;
                this.rescheduleUnread();
              }
              return changed === true;
            } catch (err) {
              this.warnDispatchError(err);
              return false;
            }
          },
        };
        const outcome = await this.carry(message, number, context);
        if (outcome.outcome === 'delivered') {
          if (!committed) {
            this.deps.repo.markNotified(message.id, 'chat');
          }
          this.rescheduleUnread();
          continue;
        }
        if (committed) continue;
        if (outcome.outcome === 'failed') {
          this.deps.repo.markFailed(message.id, outcome.reason);
          continue;
        }
        this.deps.repo.setReason(message.id, outcome.reason);
        if (outcome.reason === 'no_wake_path') {
          // Nothing is tried for the rest of them either: each gets its reason now.
          this.retryAfter.delete(number);
          continue;
        }
        if (outcome.reason === 'terminal_not_supported') this.retryAfter.delete(number);
        else this.retryAfter.set(number, this.now() + this.retryMs);
        return;
      }
      if (this.stopped || !state.again) return;
    }
  }

  /**
   * A message that waits for its agent to read it is tried again only once the window has a wake path (its harness changed),
   * or when nobody can read it any more: the attempt then fails it with the reason.
   */
  private mayDeliver(message: ConversationMessage, cache: Map<number, boolean>): boolean {
    if (message.reason !== 'no_wake_path') return true;
    const cached = cache.get(message.toNumber);
    if (cached !== undefined) return cached;
    const target = this.deps.conversations.resolveNumber(message.toNumber);
    const deliverable = target === null || !target.enabled || target.wakePath !== null;
    cache.set(message.toNumber, deliverable);
    return deliverable;
  }

  private async carry(message: ConversationMessage, number: number, context: CarryContext): Promise<CarryOutcome> {
    try {
      return await this.deps.carrier.carry(message, context);
    } catch (err) {
      const reason = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'error';
      this.deps.warn(`[messages] delivery of message ${message.id} to W-${number} failed: ${reason}`);
      return { outcome: 'later', reason };
    }
  }

  /**
   * Marks terminal-notified messages unread in the terminal after 60 s (state stays `notified`; never sent again) and
   * keeps one unref'd timer for the next due time. Only rows the ledger says were handed to a terminal (`notified_via =
   * 'terminal'`) are watched — a chat's are not, and the watch does not depend on the window still existing. The time
   * read is the DB's `notified_at`, so a hub restart continues where the previous run left off.
   */
  private rescheduleUnread(): void {
    if (this.stopped) return;
    if (this.unreadTimer) {
      clearTimeout(this.unreadTimer);
      this.unreadTimer = null;
    }
    let now: number;
    let rows: ConversationMessage[];
    try {
      now = this.now();
      rows = this.deps.repo.notifiedUnread();
    } catch (err) {
      this.warnDispatchError(err);
      return;
    }
    let earliest: number | null = null;
    for (const row of rows) {
      const notifiedAt = row.notifiedAt === null ? null : parseDbTime(row.notifiedAt);
      if (notifiedAt === null) continue;
      const due = notifiedAt + UNREAD_IN_TERMINAL_MS;
      if (due <= now) {
        try {
          this.deps.repo.markUnreadInTerminal(row.id);
        } catch (err) {
          this.warnDispatchError(err);
        }
        continue;
      }
      if (earliest === null || due < earliest) earliest = due;
    }
    if (earliest === null || this.stopped) return;
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, earliest - now));
    const timer = setTimeout(() => {
      if (this.unreadTimer !== timer) return;
      this.unreadTimer = null;
      this.rescheduleUnread();
    }, delay);
    timer.unref?.();
    this.unreadTimer = timer;
  }

  private warnDispatchError(err: unknown): void {
    // Only the error's code is logged (never a message text or a conversation's name). The next interval or kick looks again.
    const reason = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'error';
    this.deps.warn(`[messages] dispatch failed: ${reason}`);
  }
}
