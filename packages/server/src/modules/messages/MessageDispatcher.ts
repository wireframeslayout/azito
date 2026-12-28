import type { ConversationMessage } from './ConversationMessage';
import type { Conversations } from './Conversations';
import type { SqliteMessageRepository } from './SqliteMessageRepository';

/** What became of one attempt to deliver a notice to its conversation. */
export type CarryOutcome =
  | { outcome: 'delivered' }
  /** The conversation cannot take it now; try the same message again later. */
  | { outcome: 'later'; reason: string }
  /** It will not become possible by trying again. */
  | { outcome: 'failed'; reason: string };

export interface NoticeCarrier {
  carry(message: ConversationMessage): Promise<CarryOutcome>;
}

/** After `later`, the same target is not tried again before this long; whatever happens in between waits for the next try. */
export const LATER_RETRY_MS = 5000;
/** How often the ledger is looked at when nothing else prompts it. */
export const DISPATCH_INTERVAL_MS = 30_000;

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
 * answered `later` is left alone until the retry time, and a change arriving during that wait wakes it once when the
 * wait is over, so a refused send's own bookkeeping cannot make the dispatcher spin.
 */
export class MessageDispatcher {
  private readonly targets = new Map<number, TargetRun>();
  private readonly retryAfter = new Map<number, number>();
  private readonly wakeTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private timer: ReturnType<typeof setInterval> | null = null;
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
    const at = this.retryAfter.get(target.number) ?? 0;
    if (at > this.now()) {
      this.scheduleWake(target.number, at);
      return;
    }
    void this.kick();
  }

  kick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    let byTarget: Map<number, ConversationMessage[]>;
    let now: number;
    try {
      if (this.deps.isBlocked?.()) return Promise.resolve();
      now = this.now();
      for (const [number, at] of this.retryAfter) if (at <= now) this.retryAfter.delete(number);
      byTarget = new Map<number, ConversationMessage[]>();
      for (const message of this.deps.repo.pending()) {
        const list = byTarget.get(message.toNumber);
        if (list) list.push(message);
        else byTarget.set(message.toNumber, [message]);
      }
    } catch (err) {
      this.warnDispatchError(err);
      return Promise.resolve();
    }
    const runs: Promise<void>[] = [];
    for (const [number, messages] of byTarget) {
      if ((this.retryAfter.get(number) ?? 0) > now) continue;
      this.clearWake(number);
      const current = this.targets.get(number);
      if (current) {
        current.again = true;
        runs.push(current.run);
        continue;
      }
      // `targets` is set before `run` starts on a microtask, so a change reported from inside a carrier joins this
      // target's run instead of starting another one.
      const state: TargetRun = { again: false, run: Promise.resolve() };
      state.run = Promise.resolve()
        .then(() => this.drainTarget(number, messages, state))
        .catch((err: unknown) => { this.warnDispatchError(err); })
        .finally(() => {
          if (this.targets.get(number) === state) this.targets.delete(number);
        });
      this.targets.set(number, state);
      runs.push(state.run);
    }
    return runs.length === 0 ? Promise.resolve() : Promise.all(runs).then(() => undefined);
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => { void this.kick(); }, this.deps.intervalMs ?? DISPATCH_INTERVAL_MS);
    this.timer.unref?.();
    void this.kick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const timer of this.wakeTimers.values()) clearTimeout(timer);
    this.wakeTimers.clear();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private scheduleWake(number: number, at: number): void {
    if (this.stopped || this.wakeTimers.has(number)) return;
    const timer = setTimeout(() => {
      this.wakeTimers.delete(number);
      if (this.stopped) return;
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

  private async drainTarget(number: number, initial: ConversationMessage[], state: TargetRun): Promise<void> {
    let messages = initial;
    for (;;) {
      state.again = false;
      for (const message of messages) {
        if (this.stopped) return;
        // It may have been read (or otherwise settled) since the ledger was looked at.
        if (this.deps.repo.findById(message.id)?.state !== 'pending') continue;
        const outcome = await this.carry(message, number);
        if (outcome.outcome === 'delivered') {
          this.deps.repo.markNotified(message.id);
          continue;
        }
        if (outcome.outcome === 'failed') {
          this.deps.repo.markFailed(message.id, outcome.reason);
          continue;
        }
        this.deps.repo.setReason(message.id, outcome.reason);
        this.retryAfter.set(number, this.now() + this.retryMs);
        return;
      }
      if (this.stopped || !state.again) return;
      messages = this.deps.repo.pending().filter((message) => message.toNumber === number);
    }
  }

  private async carry(message: ConversationMessage, number: number): Promise<CarryOutcome> {
    try {
      return await this.deps.carrier.carry(message);
    } catch (err) {
      const reason = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'error';
      this.deps.warn(`[messages] delivery of message ${message.id} to W-${number} failed: ${reason}`);
      return { outcome: 'later', reason };
    }
  }

  private warnDispatchError(err: unknown): void {
    // Only the error's code is logged (never a message text or a conversation's name). The next interval or kick looks again.
    const reason = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'error';
    this.deps.warn(`[messages] dispatch failed: ${reason}`);
  }
}
