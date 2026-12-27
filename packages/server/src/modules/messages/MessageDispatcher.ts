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

/**
 * Delivers pending messages as notices to their conversations. One run at a time: a kick that arrives while one is going
 * is merged into one more pass. A target that answered `later` is left alone until the retry time, so a refused send whose
 * own bookkeeping reports a change cannot make the dispatcher spin.
 */
export class MessageDispatcher {
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly retryAfter = new Map<number, number>();
  private readonly retryMs: number;

  constructor(private readonly deps: MessageDispatcherDeps) {
    this.retryMs = deps.retryMs ?? LATER_RETRY_MS;
  }

  /** A conversation changed (a turn ended, a question was answered, it came back from the CLI...). Look only if it has pending messages. */
  conversationChanged(sessionId: number): void {
    const target = this.deps.conversations.resolveSession(sessionId);
    if (!target || !this.deps.repo.hasPendingFor(target.number)) return;
    void this.kick();
  }

  kick(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    // Started on a microtask: `running` is set before any carrier runs, so a change reported from inside a carrier
    // (a refused send that catches up the conversation) joins this run instead of starting another one.
    const run = Promise.resolve().then(async () => {
      try {
        do {
          this.again = false;
          await this.runOnce();
        } while (this.again);
      } catch (err) {
        // Only the error's code is logged (never a message text or a conversation's name). The next interval or kick looks again.
        const reason = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'error';
        this.deps.warn(`[messages] dispatch failed: ${reason}`);
      } finally {
        this.running = null;
      }
    });
    this.running = run;
    return run;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.kick(); }, this.deps.intervalMs ?? DISPATCH_INTERVAL_MS);
    this.timer.unref?.();
    void this.kick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private async runOnce(): Promise<void> {
    if (this.deps.isBlocked?.()) return;
    const now = this.now();
    for (const [number, at] of this.retryAfter) if (at <= now) this.retryAfter.delete(number);
    const byTarget = new Map<number, ConversationMessage[]>();
    for (const message of this.deps.repo.pending()) {
      const list = byTarget.get(message.toNumber);
      if (list) list.push(message);
      else byTarget.set(message.toNumber, [message]);
    }
    for (const [number, messages] of byTarget) {
      if ((this.retryAfter.get(number) ?? 0) > now) continue;
      for (const message of messages) {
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
        break;
      }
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
}
