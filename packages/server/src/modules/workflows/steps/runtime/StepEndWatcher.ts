import { randomUUID } from 'crypto';
import { KeyedMutex } from '../../../../shared/keyedMutex';
import { REQUEST_QUESTION_PREFIX, type RestoredStep, type StepEnd } from '../StepRuntime';
import { decideStepEnd, type StepEndDecision } from './decideStepEnd';
import type { StepConversations, StepTurn } from './StepConversations';
import { askAgainMessage } from './stepPrompt';
import type { StepSender } from './StepSender';
import { stopWithin } from './stopWithin';
import type { SqliteStepSessionRepository, StepSessionRow } from './SqliteStepSessionRepository';

export interface StepOutcomes {
  onEnd(stepRowId: number, end: StepEnd): Promise<void>;
  withdrawQuestion(stepRowId: number, questionId: string): Promise<void>;
}

export interface StepEndWatcherDeps {
  conversations: StepConversations;
  rows: SqliteStepSessionRepository;
  sender: StepSender;
  steps: StepOutcomes;
  /** How long nothing has to happen before an agent that did not report is taken to have finished. */
  quietMs: number;
  /** How long what an agent scheduled is waited for. */
  scheduleMs: number;
  /** How long a stop is waited for before what follows goes on without it. */
  stopMs: number;
  warn(message: string): void;
}

interface Watched {
  sessionId: number;
  /** The row's message was handed over: its end is looked for. */
  handedOver: boolean;
  /** Background work was seen while the row ran: a turn of the agent's own may follow it. */
  hadBackground: boolean;
  /** The message whose end has been told (a question waits for its answer). */
  told: string | null;
  /** The permission request the run was told of. */
  requestId: number | null;
  quiet: boolean;
  quietTimer: NodeJS.Timeout | null;
  scheduleExpired: boolean;
  scheduleTimer: NodeJS.Timeout | null;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Follows the conversations of the running rows and tells each end once. */
export class StepEndWatcher {
  private watched = new Map<number, Watched>();
  private locks = new KeyedMutex();
  private unsubscribe: () => void;

  constructor(private deps: StepEndWatcherDeps) {
    this.unsubscribe = deps.conversations.onChanged((sessionId) => {
      for (const [rowId, watched] of this.watched) {
        if (watched.sessionId !== sessionId) continue;
        // Looked at as the change is told: a look later may find the work over already.
        watched.hadBackground ||= deps.conversations.hasBackground(sessionId);
        this.look(rowId);
      }
    });
  }

  /** The row's message goes to this conversation: what runs there from now on is the row's. */
  expect(rowId: number, sessionId: number): Watched {
    let watched = this.watched.get(rowId);
    if (!watched) {
      watched = {
        sessionId, handedOver: false, hadBackground: false, told: null, requestId: null,
        quiet: false, quietTimer: null, scheduleExpired: false, scheduleTimer: null,
      };
      this.watched.set(rowId, watched);
    }
    return watched;
  }

  /**
   * A row taken up after a restart of the hub. What was seen of it is gone: it is taken to have had background work. One
   * watched already keeps what is known.
   */
  restore(rowId: number, sessionId: number, restored: Pick<RestoredStep, 'told' | 'requestId'>): void {
    if (this.watched.has(rowId)) return;
    const watched = this.expect(rowId, sessionId);
    watched.hadBackground = true;
    watched.told = restored.told;
    watched.requestId = restored.requestId;
  }

  /** The row's message was handed over to this conversation. */
  watch(rowId: number, sessionId: number): void {
    this.expect(rowId, sessionId).handedOver = true;
    this.look(rowId);
  }

  forget(rowId: number): void {
    const watched = this.watched.get(rowId);
    if (!watched) return;
    this.clearQuiet(watched);
    if (watched.scheduleTimer) clearTimeout(watched.scheduleTimer);
    this.watched.delete(rowId);
  }

  close(): void {
    this.unsubscribe();
    for (const rowId of [...this.watched.keys()]) this.forget(rowId);
  }

  private look(rowId: number): void {
    // One look at a row at a time, never inside the call that reported the change.
    void this.locks.withLock(String(rowId), () => this.evaluate(rowId)).catch((err: unknown) => {
      this.deps.warn(`[steps] step row ${rowId} could not be looked at: ${messageOf(err)}`);
    });
  }

  private async evaluate(rowId: number): Promise<void> {
    const watched = this.watched.get(rowId);
    if (!watched?.handedOver) return;
    const row = this.deps.rows.get(rowId);
    if (!row || row.state !== 'running') return this.forget(rowId);
    if (row.commandId === null || row.commandId === watched.told) return;
    const look = this.deps.conversations.look(watched.sessionId, row.commandId);
    const decision = decideStepEnd({
      look,
      report: row.reportTurn === row.commandId ? row.report : null,
      askedAgain: row.askedAgain,
      quiet: watched.quiet,
      scheduleExpired: watched.scheduleExpired,
    });
    if (decision.type !== 'request' && watched.requestId !== null) await this.withdraw(rowId, watched);
    if (decision.type !== 'wait_quiet' && decision.type !== 'ask_again' && decision.type !== 'end') this.clearQuiet(watched);
    await this.follow(row, watched, look, decision);
  }

  private async follow(row: StepSessionRow, watched: Watched, look: StepTurn, decision: StepEndDecision): Promise<void> {
    switch (decision.type) {
      case 'wait':
        return;
      case 'wait_quiet':
        watched.quietTimer ??= setTimeout(() => {
          watched.quiet = true;
          this.look(row.id);
        }, this.deps.quietMs);
        return;
      case 'wait_schedule':
        watched.scheduleTimer ??= setTimeout(() => {
          watched.scheduleExpired = true;
          this.look(row.id);
        }, this.deps.scheduleMs);
        return;
      case 'request':
        return this.tellRequest(row.id, watched, look.number, decision.requestId);
      case 'ask_again':
        return this.askAgain(row, watched);
      case 'end':
        return this.end(row, watched, look, decision.end);
    }
  }

  private tellRequest(rowId: number, watched: Watched, number: number, requestId: number): void {
    if (watched.requestId === requestId) return;
    watched.requestId = requestId;
    this.tell(rowId, {
      outcome: 'question',
      questionId: `${REQUEST_QUESTION_PREFIX}${requestId}`,
      question: `許可を求めています。W-${number} を開いて答えてください`,
    });
  }

  private async withdraw(rowId: number, watched: Watched): Promise<void> {
    const questionId = `${REQUEST_QUESTION_PREFIX}${watched.requestId}`;
    watched.requestId = null;
    await this.deps.steps.withdrawQuestion(rowId, questionId);
  }

  private async askAgain(row: StepSessionRow, watched: Watched): Promise<void> {
    this.clearQuiet(watched);
    const commandId = randomUUID();
    const text = askAgainMessage(row.reportCode!);
    if (!this.deps.rows.nextCommand(row.run, row.id, commandId, true, text)) return this.forget(row.id);
    try {
      await this.deps.sender.send({ run: row.run, rowId: row.id, sessionId: watched.sessionId, commandId, text });
    } catch (err) {
      // Called off meanwhile: nobody waits for this end.
      if (!this.watched.has(row.id)) return;
      this.forget(row.id);
      this.tell(row.id, { outcome: 'error', reason: `ask_again_failed: ${messageOf(err)}` });
      return;
    }
    // Called off or ended while it was being sent: a stop that came then found nothing of it to stop.
    if (this.watched.get(row.id) === watched) return;
    // Only that message: what another row or a person has written to the conversation since is theirs.
    await this.deps.conversations.stopMessage(watched.sessionId, commandId).catch((err: unknown) => {
      this.deps.warn(`[steps] asking conversation ${watched.sessionId} again could not be stopped: ${messageOf(err)}`);
    });
  }

  private async end(row: StepSessionRow, watched: Watched, look: StepTurn, end: StepEnd): Promise<void> {
    watched.told = row.commandId;
    // Before anything is waited for: the question that is told is not replaced by a later report.
    if (end.outcome === 'question') this.deps.rows.setToldQuestion(row.run, row.id, end.questionId);
    else this.forget(row.id);
    // What is left running is ended before the run goes on, or waits for the user: the conversation is given more. A row
    // that had background work may still get a turn of the agent's own, though nothing is listed now.
    const failure = look.background || look.scheduled || watched.hadBackground ? await this.stopLeftovers(watched.sessionId) : null;
    if (failure === null) return this.tell(row.id, end);
    // Not gone on as if it were over: something may still be at work in the worktree.
    this.forget(row.id);
    const said = 'reason' in end ? end.reason : null;
    // What an agent wrote stays apart from the hub's words: a report's reason is the agent's, as is `agentText`.
    const agentText = end.outcome === 'failed' || end.outcome === 'done' ? said : 'agentText' in end ? end.agentText : undefined;
    const ofHub = end.outcome === 'failed' || end.outcome === 'done' || said === null ? '' : `: ${said}`;
    this.tell(row.id, {
      outcome: 'error', reason: `leftovers_not_stopped: ${failure}; ${end.outcome}${ofHub}`, ...(agentText && { agentText }),
    });
  }

  /** The message of what could not be stopped, or null. */
  private async stopLeftovers(sessionId: number): Promise<string | null> {
    try {
      await stopWithin(this.deps.conversations, sessionId, this.deps.stopMs);
      return null;
    } catch (err) {
      this.deps.warn(`[steps] what conversation ${sessionId} left running could not be stopped: ${messageOf(err)}`);
      return messageOf(err);
    }
  }

  /** Not waited for: what follows from an end may wait a long time for a place. */
  private tell(rowId: number, end: StepEnd): void {
    void this.deps.steps.onEnd(rowId, end).catch((err: unknown) => {
      this.deps.warn(`[steps] the end of step row ${rowId} could not be recorded: ${messageOf(err)}`);
    });
  }

  private clearQuiet(watched: Watched): void {
    if (watched.quietTimer) clearTimeout(watched.quietTimer);
    watched.quietTimer = null;
    watched.quiet = false;
  }
}
