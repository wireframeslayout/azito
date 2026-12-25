import type { KeyedMutex } from '../../shared/keyedMutex';
import type { IRunnerHost } from './host/IRunnerHost';
import { RunnerUnreachableError, type Receipt } from './host/RunnerLink';
import { SessionError, type Session, type SessionCommand, type SessionTurn } from './Session';
import type { LiveRunner, SessionRunners } from './SessionRunners';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';

export interface SessionDeliveryDeps {
  host: IRunnerHost;
  runners: SessionRunners;
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  mutex: KeyedMutex;
  changed(sessionId: number): void;
  warn(message: string): void;
}

/** How often one message is taken up again by this hub before it is given up: a runner that ends on it every time. */
const MAX_DELIVERIES = 3;

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Gets recorded messages to the runner, once. A message is sent again only while it is certain `claude` never had it
 * (no receipt and, with the runner gone, not in its ledger). What cannot be told is shown as broken for the user to decide.
 */
export class SessionDelivery {
  private readonly attempts = new Map<string, number>();

  constructor(private readonly deps: SessionDeliveryDeps) {}

  /** Runs `work` alone among what touches this conversation's runner. */
  exclusive<T>(sessionId: number, work: () => Promise<T>): Promise<T> {
    return this.deps.mutex.withLock(`session:${sessionId}`, work);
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
      if (err instanceof RunnerUnreachableError) return;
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
      if (!session || session.archivedAt) return;
      // Attach even when nothing is pending: a runner that hears from no hub ends itself.
      const live = await this.deps.runners.attach(session);
      if (this.deps.turns.unfinished(session.id).length === 0) return;
      if (live) return this.resend(session, this.deps.turns.unfinished(session.id));
      const ref = { sessionId: session.id, sessionGeneration: session.generation };
      // A runner or a claude that is still a process may still deliver or finish: looked at again later.
      if (session.runnerInstance > 0 && await this.deps.host.isRunning(ref, session.runnerInstance)) return;
      this.deps.runners.drainFile(session);
      await this.settleOrphans(session);
      this.deps.changed(session.id);
    });
  }

  /** The runner is gone. What it never wrote down is sent to a new one; the rest is broken. */
  private async settleOrphans(session: Session): Promise<void> {
    const ledger = this.deps.host.readLedger({ sessionId: session.id, sessionGeneration: session.generation });
    const turns = this.deps.turns.unfinished(session.id);
    let broken = false;
    for (const turn of turns) {
      const command = this.deps.turns.command(turn.commandId)!;
      const phase = ledger.get(turn.commandId);
      if (command.state === 'received' || phase !== undefined) {
        this.deps.turns.finish(turn.commandId, 'broken', phase === 'accepted' ? 'delivery_unknown' : 'runner_lost');
        broken = true;
      }
    }
    const unsent = this.deps.turns.unfinished(session.id);
    // What was queued behind a broken message is not sent into a conversation the user has not looked at.
    if (broken) for (const turn of unsent) this.deps.turns.finish(turn.commandId, 'failed', 'not_sent_after_break');
    else await this.resend(session, unsent);
  }

  private async resend(session: Session, turns: SessionTurn[]): Promise<void> {
    for (const turn of turns) {
      await this.deliver(session, turn.commandId).catch((err: unknown) => {
        this.deps.warn(`[sessions] conversation ${session.id}: a message could not be sent again: ${reasonOf(err)}`);
      });
    }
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
    try {
      return await runner.link.command({ id, kind: 'user', text });
    } catch (err) {
      const neverTaken = err instanceof RunnerUnreachableError && runner.claudeExit !== null
        && !this.deps.host.readLedger({ sessionId: session.id, sessionGeneration: session.generation }).has(id);
      if (!neverTaken) throw err;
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
