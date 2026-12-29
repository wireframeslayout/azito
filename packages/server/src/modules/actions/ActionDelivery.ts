// Hands each answer of a confirmation or to-do to the conversation that asked, once: the answer's ID is the message's, so
// that what was written down before a crash is found again instead of sent again.
import { KeyedMutex } from '../../shared/keyedMutex';
import { unreadableWarner, type Unreadable } from '../../shared/readEach';
import { chatNoticeOutcome } from '../messages/chatNoticeOutcome';
import { DISPATCH_INTERVAL_MS, LATER_RETRY_MS, type CarryOutcome } from '../messages/MessageDispatcher';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { SessionError } from '../sessions/Session';
import type { SessionService } from '../sessions/SessionService';
import type { UndeliveredAnswer } from './Action';
import type { ActionService } from './ActionService';
import { answerText } from './answerText';

export interface ActionDeliveryDeps {
  actions: Pick<ActionService, 'undelivered' | 'find' | 'answerIdOf' | 'markDelivered' | 'markUndeliverable' | 'setDeliveryReason'>;
  sessions: Pick<SessionService, 'send' | 'turnOfCommand' | 'commandState'>;
  /** Whether a question or a permission request of the conversation waits for the user. */
  isWaitingForUser(sessionId: number): boolean;
  /** True while nothing may be started or sent (an upgrade not confirmed). */
  isBlocked(): boolean;
  /** Only IDs and codes reach the log, never anything of an action. */
  warn(message: string): void;
  retryMs?: number;
  intervalMs?: number;
}

/** Refusals that trying again does not change. */
const FOR_GOOD: ReadonlySet<string> = new Set(['harness_unsupported', 'conversation_conflict', 'fork_point_missing', 'fork_incomplete']);

/** A turn's reason may quote what a program said: only its leading word is kept. */
function wordOf(reason: string): string {
  const word = reason.split(':')[0]!;
  return /^[a-z_]+$/.test(word) ? word : 'failed';
}

function codeOf(err: unknown): string {
  const { code } = err as { code?: unknown };
  return typeof code === 'string' ? code : 'error';
}

/** `null` stands for the answers whose conversation is gone. */
type Target = number | null;

export class ActionDelivery {
  /** One at a time for each conversation: its answers go in order, and reading one by a tool waits for a send. */
  private readonly mutex = new KeyedMutex();
  private readonly queued = new Map<Target, Promise<void>>();
  private readonly retryAfter = new Map<Target, number>();
  private readonly wakeTimers = new Map<Target, ReturnType<typeof setTimeout>>();
  private readonly unreadable: Unreadable;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: ActionDeliveryDeps) {
    this.unreadable = unreadableWarner('[actions] action', deps.warn);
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
    for (const timer of this.wakeTimers.values()) clearTimeout(timer);
    this.wakeTimers.clear();
  }

  /** Looks at everything that waits. Does nothing before `start` and after `stop`. */
  kick(): Promise<void> {
    return this.deliverWhere(() => true);
  }

  /** A turn ended, the conversation came back from the CLI or from the archive... */
  conversationChanged(sessionId: number): void {
    void this.deliverWhere((target) => target === sessionId);
  }

  /** The agent has read the answer with its tool: it counts as handed over, unless it is already written down as a message. */
  async handOver(actionId: number): Promise<void> {
    const action = this.deps.actions.find(actionId);
    if (action?.state !== 'answered') return;
    await this.mutex.withLock(String(action.sessionId), async () => {
      if (this.deps.actions.find(actionId)?.state !== 'answered') return;
      if (this.deps.sessions.turnOfCommand(this.deps.actions.answerIdOf(actionId)!)) return;
      this.deps.actions.markDelivered(actionId);
    });
  }

  private get isIdle(): boolean {
    return this.timer === null || this.deps.isBlocked();
  }

  private deliverWhere(isWanted: (target: Target) => boolean): Promise<void> {
    if (this.isIdle) return Promise.resolve();
    try {
      const targets = new Set(this.deps.actions.undelivered(this.unreadable).map(({ action }) => action.sessionId));
      return Promise.all([...targets].filter(isWanted).map((target) => this.enqueue(target))).then(() => undefined);
    } catch (err) {
      // Called from where the answer was written and the conversation changed: neither fails over this.
      this.warnFailed(err);
      return Promise.resolve();
    }
  }

  private warnFailed(err: unknown): void {
    this.deps.warn(`[actions] delivery of answers failed: ${codeOf(err)}`);
  }

  private enqueue(target: Target): Promise<void> {
    const waiting = this.queued.get(target);
    if (waiting) return waiting;
    const run = this.mutex.withLock(String(target), () => {
      this.queued.delete(target);
      return this.drain(target);
    }).catch((err: unknown) => this.warnFailed(err));
    this.queued.set(target, run);
    return run;
  }

  private async drain(target: Target): Promise<void> {
    for (;;) {
      if (this.isIdle) return;
      const at = this.retryAfter.get(target);
      if (at !== undefined && at > Date.now()) return this.scheduleWake(target, at);
      const next = this.deps.actions.undelivered(this.unreadable).find(({ action }) => action.sessionId === target);
      if (!next) break;
      const outcome = await this.carry(next);
      // Stopped while sending: the next start reads what became of it.
      if (this.timer === null) return;
      const { id } = next.action;
      if (outcome.outcome === 'delivered') this.deps.actions.markDelivered(id);
      else if (outcome.outcome === 'failed') this.deps.actions.markUndeliverable(id, outcome.reason);
      else {
        // What is behind it waits too. The time is set before the write, whose notice asks for another look.
        const retry = Date.now() + (this.deps.retryMs ?? LATER_RETRY_MS);
        this.retryAfter.set(target, retry);
        this.deps.actions.setDeliveryReason(id, outcome.reason);
        return this.scheduleWake(target, retry);
      }
    }
    this.retryAfter.delete(target);
  }

  private scheduleWake(target: Target, at: number): void {
    if (this.timer === null || this.wakeTimers.has(target)) return;
    const timer = setTimeout(() => {
      this.wakeTimers.delete(target);
      // A timer may fire just before the clock reaches `at`: `drain` then schedules the rest of the wait.
      void this.enqueue(target);
    }, Math.max(0, at - Date.now()));
    timer.unref?.();
    this.wakeTimers.set(target, timer);
  }

  private async carry({ action, answerId }: UndeliveredAnswer): Promise<CarryOutcome> {
    const { sessionId } = action;
    if (sessionId === null) return { outcome: 'failed', reason: 'conversation_gone' };
    const before = this.outcomeOfTurn(sessionId, answerId);
    if (before) return before;
    if (this.deps.isWaitingForUser(sessionId)) return { outcome: 'later', reason: 'waiting_input' };
    try {
      await this.deps.sessions.send(sessionId, { id: answerId, text: answerText(action), kind: 'answer' });
    } catch (err) {
      // It may have been written down before it failed.
      return this.outcomeOfTurn(sessionId, answerId) ?? this.outcomeOfRefusal(action.id, err);
    }
    return this.outcomeOfTurn(sessionId, answerId)!;
  }

  /** What became of the message of this answer; null while none was written down. */
  private outcomeOfTurn(sessionId: number, answerId: string): CarryOutcome | null {
    const turn = this.deps.sessions.turnOfCommand(answerId);
    if (!turn) return null;
    if (turn.sessionId !== sessionId || turn.kind !== 'answer') return { outcome: 'failed', reason: 'id_reused' };
    const commandState = this.deps.sessions.commandState(answerId);
    // A reply that failed (a usage limit, say) is of a conversation that has the answer.
    if (turn.state === 'failed' && commandState === 'received') return { outcome: 'delivered' };
    const outcome = chatNoticeOutcome(turn, commandState);
    return outcome.outcome === 'delivered' ? outcome : { ...outcome, reason: wordOf(outcome.reason) };
  }

  private outcomeOfRefusal(actionId: number, err: unknown): CarryOutcome {
    if (err instanceof AgentUnreachableError) return { outcome: 'later', reason: 'server_unreachable' };
    if (!(err instanceof SessionError)) {
      this.deps.warn(`[actions] answer of action ${actionId} not delivered now: ${codeOf(err)}`);
      return { outcome: 'later', reason: 'error' };
    }
    if (err.code === 'session_not_found') return { outcome: 'failed', reason: 'conversation_gone' };
    if (FOR_GOOD.has(err.code)) return { outcome: 'failed', reason: err.code };
    return { outcome: 'later', reason: err.code === 'owned_by_terminal' ? 'in_terminal' : err.code };
  }
}
