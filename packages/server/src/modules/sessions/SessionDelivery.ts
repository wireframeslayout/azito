import type { KeyedMutex } from '../../shared/keyedMutex';
import type { IRunnerHost } from './host/IRunnerHost';
import type { ForkPoints } from './forkPoint';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { HubStoppingError } from './stopGate';
import { RunnerUnreachableError, type Receipt } from './host/RunnerLink';
import type { SessionRequests } from './requests/SessionRequests';
import { findConversationHarness } from './harness/conversationHarnesses';
import { SessionError, type Session, type SessionCommand, type SessionProblem } from './Session';
import { RunnerBusyError, type LiveRunner, type SessionRunners } from './SessionRunners';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';

export interface SessionDeliveryDeps {
  host: IRunnerHost;
  runners: SessionRunners;
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  requests: SessionRequests;
  mutex: KeyedMutex;
  forkPoints: ForkPoints;
  changed(sessionId: number): void;
  warn(message: string): void;
}

/** How often one message is taken up again by this hub before it is given up: a runner that ends on it every time. */
const MAX_DELIVERIES = 3;

/** The receipt did not come back and the ledger could not be read either: whether `claude` has the message is not known. */
class UndecidedDelivery extends RunnerUnreachableError {}

/** A machine that could not be asked or reached: what was to happen there has neither happened nor failed. */
const isOutOfReach = (err: unknown): boolean => (
  err instanceof AgentUnreachableError || (err instanceof SessionError && err.code === 'server_unreachable')
);

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Gets recorded messages to the runner, once. A message is sent again only while it is certain `claude` never had it
 * (no receipt and, with the runner gone, not in its ledger). What cannot be told is shown as broken for the user to decide.
 */
export class SessionDelivery {
  private readonly attempts = new Map<string, number>();

  constructor(private readonly deps: SessionDeliveryDeps) {}

  /** Runs `work` only if nothing is at this conversation now; false otherwise (never waits, so no two can deadlock). */
  ifFree(sessionId: number, work: () => Promise<boolean>): Promise<boolean> {
    if (!this.isFree(sessionId)) return Promise.resolve(false);
    return this.exclusive(sessionId, work);
  }

  /** Whether nothing is at this conversation now: what `ifFree` would run on. */
  isFree(sessionId: number): boolean {
    return !this.deps.mutex.isLocked(`session:${sessionId}`);
  }

  /** Runs `work` alone among what touches this conversation's runner. */
  exclusive<T>(sessionId: number, work: () => Promise<T>): Promise<T> {
    return this.deps.mutex.withLock(`session:${sessionId}`, async () => {
      try {
        return await work();
      } finally {
        this.deps.runners.slots.settle(sessionId);
      }
    });
  }

  /**
   * Sends one recorded message. When it rejects, the message did not reach `claude` and the turn says so. A connection that
   * ends before the receipt is not a rejection: `reconcile` finds out from the ledger.
   */
  async deliver(session: Session, commandId: string): Promise<void> {
    const command = this.deps.turns.command(commandId);
    if (!command || command.state === 'received' || command.body === null) return;
    const attempt = (this.attempts.get(commandId) ?? 0) + 1;
    this.attempts.set(commandId, attempt);
    if (attempt > MAX_DELIVERIES) {
      this.deps.turns.finish(commandId, 'failed', 'delivery_failed');
      this.deps.changed(session.id);
      return;
    }
    let receipt: Receipt;
    try {
      receipt = await this.send(session, command, command.body);
    } catch (err) {
      // The hub is stopping: nothing is written, the next start goes on from what is there.
      if (err instanceof HubStoppingError) {
        this.attempts.set(commandId, attempt - 1);
        return;
      }
      // Not knowing, or not reaching the machine, is no attempt: it never counts towards giving the message up.
      if (err instanceof UndecidedDelivery || isOutOfReach(err)) this.attempts.set(commandId, attempt - 1);
      if (err instanceof RunnerUnreachableError || isOutOfReach(err)) return;
      // Held, not failed: it goes when the runner is done, ahead of whatever is behind it.
      if (err instanceof RunnerBusyError) {
        this.attempts.delete(commandId);
        return;
      }
      this.deps.turns.finish(commandId, 'failed', reasonOf(err));
      this.deps.changed(session.id);
      throw err;
    }
    this.settle(session.id, commandId, receipt);
  }

  /** Brings a conversation's turns in line with what its runner did, after a restart or a lost connection. */
  reconcile(sessionId: number): Promise<void> {
    return this.exclusive(sessionId, async () => {
      const session = this.deps.sessions.find(sessionId);
      if (session && !session.archivedAt) await this.catchUp(session);
    });
  }

  /**
   * What `reconcile` does, for a caller that already runs alone: what was accepted earlier is delivered or decided, in the
   * order it was accepted, before anything new is sent.
   */
  async catchUp(session: Session): Promise<void> {
    // What a harness this version does not have left is not read or decided: a version that has it takes it up as it was.
    if (!findConversationHarness(session.harness)) return;
    // Attach even when nothing is pending: a runner that hears from no hub ends itself.
    const live = await this.deps.runners.attach(session);
    if (this.deps.runners.isClosing) return;
    if (!live) {
      // A runner or a claude that is still a process may still deliver or finish: looked at again later.
      if (session.runnerInstance > 0 && await this.deps.host.isRunning(session.id)) return;
      // What the runner left unread is taken in even when no message is open (background work it cut off, say).
      if (await this.deps.runners.drainFile(session)) this.deps.changed(session.id);
      const answered = await this.settleOrphans(session);
      // Said even when nothing was open: a turn of its own or background work may have gone with the process.
      const lost = this.deps.runners.settleLost(session.id);
      if (answered || lost) this.deps.changed(session.id);
    }
    const forkProblem = await this.deps.forkPoints.stopIfWrong(session.id);
    if (forkProblem) return this.endWrongFork(session.id, forkProblem);
    if (this.deps.runners.isBlocked) return;
    this.deps.runners.flushAnswers(session.id);
    await this.pump(session.id);
  }

  /** A fork that did not go on from the reply asked for takes nothing more. */
  private async endWrongFork(sessionId: number, problem: SessionProblem): Promise<void> {
    this.deps.turns.failFork(sessionId, problem);
    await this.deps.runners.retire(sessionId);
    this.deps.changed(sessionId);
  }

  /** Sends an interrupt to the runner and the turn it was meant for, or lets it expire: never to another one. */
  async interrupt(session: Session, command: SessionCommand): Promise<void> {
    const runner = this.deps.runners.get(session.id);
    const target = command.targetCommandId;
    const stillThere = target !== null && (runner?.work.selfTurn === target || this.deps.turns.unfinished(session.id).some((turn) => turn.commandId === target));
    if (!runner || runner.instance !== command.runnerInstance || !stillThere) return this.deps.turns.expire(command.id);
    this.deps.turns.markSent(command.id);
    const receipt = await runner.link.command({ id: command.id, kind: 'interrupt', target }).catch((err: unknown) => {
      if (!(err instanceof RunnerUnreachableError)) throw err;
      return null; // decided at the next catch up
    });
    if (receipt?.outcome === 'delivered') this.deps.turns.markReceived(command.id);
    else if (receipt) this.deps.turns.expire(command.id);
  }

  private async pump(sessionId: number): Promise<void> {
    for (const command of this.deps.turns.undelivered(sessionId)) {
      const session = this.deps.sessions.find(sessionId)!;
      if (session.problem !== null) return;
      if (command.kind === 'interrupt') {
        await this.interrupt(session, command);
        // Not yet decided: nothing behind it goes ahead of it.
        if (this.isUndelivered(sessionId, command.id)) return;
      } else if (this.deps.turns.unresolved(sessionId)) {
        // What was queued behind a broken message is not sent into a conversation the user has not looked at.
        this.deps.turns.finish(command.id, 'failed', 'not_sent_after_break');
      } else {
        await this.deliver(session, command.id).catch((err: unknown) => {
          this.deps.warn(`[sessions] conversation ${sessionId}: a message could not be sent again: ${reasonOf(err)}`);
        });
        // Still undelivered: nothing behind it goes ahead of it.
        if (this.isUndelivered(sessionId, command.id)) return;
      }
    }
  }

  private isUndelivered(sessionId: number, commandId: string): boolean {
    return this.deps.turns.undelivered(sessionId).some((command) => command.id === commandId);
  }

  /** The runner is gone. What it wrote down or gave a receipt for is broken; interrupts meant for it expire. */
  private async settleOrphans(session: Session): Promise<boolean> {
    const said = await this.deps.runners.lastExit(session);
    const ledger = await this.deps.host.readLedger({ sessionId: session.id, sessionGeneration: session.generation });
    const answered = this.deps.requests.settle(session.id, (requestId) => ledger.get(`response:${requestId}`) ?? 'none');
    for (const command of this.deps.turns.undelivered(session.id)) if (command.kind === 'interrupt') this.deps.turns.expire(command.id);
    for (const turn of this.deps.turns.unfinished(session.id)) {
      const phase = ledger.get(turn.commandId);
      if (this.deps.turns.command(turn.commandId)!.state !== 'received' && phase === undefined) continue;
      const gone = said ? `claude_exited: ${said}` : null;
      this.deps.turns.finish(turn.commandId, 'broken', phase === 'accepted' ? `delivery_unknown${gone ? `: ${gone}` : ''}` : gone ?? 'runner_lost');
    }
    return answered;
  }

  /**
   * A message the runner did not write down (its `claude` had ended, or a later start replaced it) is given to a new
   * runner once. When that one ends too, `claude` does not run here, and the reason is the answer.
   */
  private async send(session: Session, command: SessionCommand, text: string): Promise<Receipt> {
    let runner = await this.deps.runners.ensure(session);
    for (let attempt = 1; ; attempt += 1) {
      this.deps.turns.markSent(command.id);
      const receipt = await this.offer(runner, session, command.id, text);
      if (receipt.outcome === 'unknown' && runner.claudeExit) return { outcome: 'unknown', reason: runner.claudeExit };
      if (receipt.outcome !== 'rejected') return receipt;
      if (attempt === 2) {
        throw new SessionError(502, 'start_failed', `Claude Code ended before it took the message: ${runner.claudeExit || receipt.reason || 'no reason given'}`);
      }
      await this.deps.runners.retire(session.id);
      runner = await this.deps.runners.ensure(this.deps.sessions.find(session.id)!);
    }
  }

  private async offer(runner: LiveRunner, session: Session, id: string, text: string): Promise<Receipt> {
    // The last moment before it is sent: nothing is, once the gate has closed.
    this.deps.runners.assertNotBlocked();
    try {
      return await runner.link.command({ id, kind: 'user', text });
    } catch (err) {
      if (!(err instanceof RunnerUnreachableError) || runner.claudeExit === null) throw err;
      const ledger = await this.deps.host.readLedger({ sessionId: session.id, sessionGeneration: session.generation })
        .catch((unreadable: unknown) => {
          if (unreadable instanceof HubStoppingError) throw unreadable;
          throw new UndecidedDelivery(reasonOf(unreadable));
        });
      if (ledger.has(id)) throw err;
      return { outcome: 'rejected', reason: 'claude ended' };
    }
  }

  private settle(sessionId: number, commandId: string, receipt: Receipt): void {
    if (receipt.outcome === 'rejected') {
      this.deps.turns.finish(commandId, 'failed', receipt.reason ?? 'rejected');
    } else {
      this.attempts.delete(commandId);
      this.deps.turns.markReceived(commandId);
      if (receipt.outcome === 'unknown') {
        this.deps.turns.finish(commandId, 'broken', receipt.reason ? `delivery_unknown: ${receipt.reason.slice(-500)}` : 'delivery_unknown');
      }
    }
    this.deps.changed(sessionId);
  }
}
