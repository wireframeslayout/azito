// Hands each answer of a confirmation or to-do to the conversation that asked, once: the answer's ID is the message's, so
// that what was written down before a crash is found again instead of sent again.
import { KeyedMutex } from '../../shared/keyedMutex';
import { unreadableWarner, type Unreadable } from '../../shared/readEach';
import { chatNoticeOutcome } from '../messages/chatNoticeOutcome';
import { DISPATCH_INTERVAL_MS, LATER_RETRY_MS, type CarryOutcome } from '../messages/MessageDispatcher';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { SessionError } from '../sessions/Session';
import type { SessionService } from '../sessions/SessionService';
import { RunnerUnreachableError } from '../sessions/host/RunnerLink';
import { HubStoppingError } from '../sessions/stopGate';
import { ExecutionBlockedError } from '../system/generation/ExecutionBlockedError';
import type { UndeliveredAnswer } from './Action';
import { reasonWord, type ActionService } from './ActionService';
import { answerText } from './answerText';

export interface ActionDeliveryDeps {
  actions: Pick<ActionService, 'undelivered' | 'find' | 'answerCommandOf' | 'followMessages' | 'markDelivered' | 'markUndeliverable' | 'setDeliveryReason'>;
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

/** The longest wait between two tries of a conversation that keeps giving the same reason. */
const RETRY_MAX_MS = 5 * 60_000;
/** Waits that end when something elsewhere does, which nothing tells of: they stay short. */
const SHORT_WAITS: ReadonlySet<string> = new Set(['too_many_conversations', 'open_elsewhere']);
const SHORT_RETRY_MAX_MS = 30_000;
/**
 * Unexplained failures in a row, with no message written, give one answer up (those behind it go on) when there are this
 * many and they have gone on this long: changes of the conversation make tries follow each other closely.
 */
const SEND_FAILURES_BEFORE_GIVING_UP = 5;
const SEND_FAILING_BEFORE_GIVING_UP_MS = 5 * 60_000;

function codeOf(err: unknown): string {
  const { code } = err as { code?: unknown };
  return typeof code === 'string' ? code : 'error';
}

/** `null` stands for the answers whose conversation is gone. */
type Target = number | null;

/** A conversation that could not take its answer: not tried again before `until` unless something of it changes. */
interface Wait {
  reason: string;
  delayMs: number;
  until: number;
}

export class ActionDelivery {
  /** One at a time for each conversation: its answers go in order, and reading one by a tool waits for a send. */
  private readonly mutex = new KeyedMutex();
  private readonly queued = new Map<Target, Promise<void>>();
  private readonly waits = new Map<Target, Wait>();
  private readonly carrying = new Set<Target>();
  private readonly changedWhileCarrying = new Set<Target>();
  /** Unexplained failures in a row, by action. */
  private readonly sendFailures = new Map<number, { count: number; since: number }>();
  private readonly warned = new Set<string>();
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

  /** A turn ended, the conversation came back from the CLI or from the archive...: it is looked at again at once. */
  conversationChanged(sessionId: number): void {
    const wait = this.waits.get(sessionId);
    // What a send itself changes is no sign that the next one would go through.
    if (this.carrying.has(sessionId)) this.changedWhileCarrying.add(sessionId);
    else if (wait) wait.until = 0;
    void this.deliverWhere((target) => target === sessionId);
  }

  /**
   * The agent asks for the answer with its tool, the one place that says whether it may be shown. `on_its_way`: it is
   * written down as a message whose turn has neither begun nor ended, and showing it too would give it twice. `read`: it
   * may be shown; one still to be handed over then counts as handed over.
   */
  async handOver(actionId: number): Promise<'read' | 'on_its_way'> {
    const { sessionId } = this.deps.actions.find(actionId)!;
    return this.mutex.withLock(String(sessionId), async () => {
      const action = this.deps.actions.find(actionId);
      const commandId = this.deps.actions.answerCommandOf(actionId);
      if (!action || commandId === null) return 'read';
      const turn = sessionId === null ? null : this.deps.sessions.turnOfCommand(commandId);
      const isItsTurn = turn !== null && turn.kind === 'answer' && turn.sessionId === sessionId;
      if (isItsTurn && turn.startedAt === null && turn.endedAt === null) return 'on_its_way';
      if (action.state !== 'answered') return 'read';
      const sent = sessionId === null ? null : this.outcomeOfTurn(sessionId, commandId);
      if (sent?.outcome === 'failed') this.deps.actions.markUndeliverable(actionId, sent.reason);
      else this.deps.actions.markDelivered(actionId);
      return 'read';
    });
  }

  private get isIdle(): boolean {
    return this.timer === null || this.deps.isBlocked();
  }

  private deliverWhere(isWanted: (target: Target) => boolean): Promise<void> {
    if (this.isIdle) return Promise.resolve();
    try {
      this.deps.actions.followMessages();
      const targets = new Set(this.deps.actions.undelivered(this.unreadable).map(({ action }) => action.sessionId));
      return Promise.all([...targets].filter(isWanted).map((target) => this.enqueue(target))).then(() => undefined);
    } catch (err) {
      // Called from where the answer was written and the conversation changed: neither fails over this.
      this.warnFailed(err);
      return Promise.resolve();
    }
  }

  /** Once for each thing and reason: what keeps failing is tried again and again. */
  private warnOnce(what: string, code: string, message: string): void {
    const key = `${what}:${code}`;
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.deps.warn(`[actions] ${message}: ${code}`);
  }

  private warnFailed(err: unknown): void {
    this.warnOnce('delivery', codeOf(err), 'delivery of answers failed');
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
      const wait = this.waits.get(target);
      if (wait && wait.until > Date.now()) return this.scheduleWake(target, wait.until);
      const next = this.deps.actions.undelivered(this.unreadable).find(({ action }) => action.sessionId === target);
      if (!next) break;
      const outcome = await this.carryWatched(target, next);
      // Stopped while sending: the next start reads what became of it.
      if (this.timer === null) return;
      const { id } = next.action;
      // Only failures in a row count.
      if (outcome.outcome !== 'later' || outcome.reason !== 'error') this.sendFailures.delete(id);
      if (outcome.outcome === 'later') return this.waitFor(target, id, outcome.reason);
      this.waits.delete(target);
      if (outcome.outcome === 'delivered') this.deps.actions.markDelivered(id);
      else this.deps.actions.markUndeliverable(id, outcome.reason);
    }
    this.waits.delete(target);
  }

  private async carryWatched(target: Target, next: UndeliveredAnswer): Promise<CarryOutcome> {
    this.changedWhileCarrying.delete(target);
    this.carrying.add(target);
    try {
      return await this.carry(next);
    } finally {
      this.carrying.delete(target);
    }
  }

  /** What is behind this answer waits too, twice as long each time the reason stays the same. */
  private waitFor(target: Target, actionId: number, reason: string): void {
    const base = this.deps.retryMs ?? LATER_RETRY_MS;
    const before = this.waits.get(target);
    const max = SHORT_WAITS.has(reason) ? SHORT_RETRY_MAX_MS : RETRY_MAX_MS;
    const delayMs = before?.reason === reason ? Math.min(before.delayMs * 2, max) : base;
    const until = Date.now() + (this.changedWhileCarrying.has(target) ? base : delayMs);
    // Set before the write, whose notice asks for another look.
    this.waits.set(target, { reason, delayMs, until });
    this.deps.actions.setDeliveryReason(actionId, reason);
    this.scheduleWake(target, until);
  }

  private scheduleWake(target: Target, at: number): void {
    if (this.timer === null) return;
    clearTimeout(this.wakeTimers.get(target));
    const timer = setTimeout(() => {
      this.wakeTimers.delete(target);
      // A timer may fire just before the clock reaches `at`: `drain` then schedules the rest of the wait.
      void this.enqueue(target);
    }, Math.max(0, at - Date.now()));
    timer.unref?.();
    this.wakeTimers.set(target, timer);
  }

  private async carry({ action, commandId }: UndeliveredAnswer): Promise<CarryOutcome> {
    const { sessionId } = action;
    if (sessionId === null) return { outcome: 'failed', reason: 'conversation_gone' };
    const before = this.outcomeOfTurn(sessionId, commandId);
    if (before) return before;
    let text: string;
    try {
      text = answerText(action);
    } catch (err) {
      this.warnOnce(`action ${action.id}`, codeOf(err), `answer of action ${action.id} cannot be put into words`);
      return { outcome: 'failed', reason: 'unwritable_answer' };
    }
    if (this.deps.isWaitingForUser(sessionId)) return { outcome: 'later', reason: 'waiting_input' };
    try {
      await this.deps.sessions.send(sessionId, { id: commandId, text, kind: 'answer' });
    } catch (err) {
      // It may have been written down before it failed.
      return this.outcomeOfTurn(sessionId, commandId) ?? this.outcomeOfRefusal(action.id, err);
    }
    return this.outcomeOfTurn(sessionId, commandId)!;
  }

  /** What became of the message of this answer; null while none was written down. */
  private outcomeOfTurn(sessionId: number, commandId: string): CarryOutcome | null {
    const turn = this.deps.sessions.turnOfCommand(commandId);
    if (!turn) return null;
    if (turn.sessionId !== sessionId || turn.kind !== 'answer') return { outcome: 'failed', reason: 'id_reused' };
    const commandState = this.deps.sessions.commandState(commandId);
    // A runner that took it has handed it over, also where the reply failed (a usage limit) or the turn was cut off: a
    // cut-off one is the user's to go on with, and is noted on the action.
    const cutOrFailed = turn.state === 'failed' || (turn.state === 'broken' && !turn.reason?.startsWith('delivery_unknown'));
    if (cutOrFailed && commandState === 'received') return { outcome: 'delivered' };
    const outcome = chatNoticeOutcome(turn, commandState);
    return outcome.outcome === 'delivered' ? outcome : { ...outcome, reason: reasonWord(outcome.reason) };
  }

  /** Only for a send that wrote no message down: giving the answer up then cannot make it arrive twice. */
  private outcomeOfRefusal(actionId: number, err: unknown): CarryOutcome {
    if (err instanceof AgentUnreachableError || err instanceof RunnerUnreachableError) return { outcome: 'later', reason: 'server_unreachable' };
    if (err instanceof ExecutionBlockedError || err instanceof HubStoppingError) return { outcome: 'later', reason: 'blocked' };
    if (!(err instanceof SessionError)) {
      this.warnOnce(`action ${actionId}`, codeOf(err), `answer of action ${actionId} not delivered now`);
      const before = this.sendFailures.get(actionId);
      const failing = { count: (before?.count ?? 0) + 1, since: before?.since ?? Date.now() };
      this.sendFailures.set(actionId, failing);
      const givenUp = failing.count >= SEND_FAILURES_BEFORE_GIVING_UP && Date.now() - failing.since >= SEND_FAILING_BEFORE_GIVING_UP_MS;
      return givenUp ? { outcome: 'failed', reason: 'send_failed' } : { outcome: 'later', reason: 'error' };
    }
    if (err.code === 'session_not_found') return { outcome: 'failed', reason: 'conversation_gone' };
    if (FOR_GOOD.has(err.code)) return { outcome: 'failed', reason: err.code };
    return { outcome: 'later', reason: err.code === 'owned_by_terminal' ? 'in_terminal' : err.code };
  }
}
