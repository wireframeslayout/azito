import type { SqliteDatabase } from '../../../shared/db/Database';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { RunRef } from '../../runs/Run';
import { writeStepsRun } from '../../runs/runWrite';
import type { WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { applyDecision, type SendBack } from './applyDecision';
import { decideNext } from './decideNext';
import { StepRequestOutdatedError } from './errors';
import { runStatus } from './runStatus';
import { SqliteRunStepRepository, type StepRowChange } from './SqliteRunStepRepository';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';
import type { StepRow } from './StepRow';
import { REQUEST_QUESTION_PREFIX, type StepEnd, type StepRuntime, type StepStart } from './StepRuntime';

export type ConfirmDecision = { type: 'approve' } | { type: 'reject'; comment: string };

type FinalEnd = Exclude<StepEnd, { outcome: 'question' }>;

function changeFor(end: FinalEnd, row: StepRow, snapshot: WorkflowRunSnapshot | null): StepRowChange {
  const summary = 'summary' in end ? end.summary : undefined;
  if (!snapshot) return { state: 'confirm', reason: 'snapshot_mismatch', summary };
  if (end.outcome === 'failed') return { state: 'failed', reason: end.reason, summary };
  if (end.outcome !== 'done') return { state: 'confirm', reason: `${end.outcome}: ${end.reason}` };
  const step = snapshot.steps.find((s) => s.id === row.stepId)!;
  return { state: step.confirm ? 'confirm' : 'done', summary };
}

/** An end that is the partner's own result, not a report that none came. */
function isResult(end: StepEnd): boolean {
  return end.outcome === 'done' || end.outcome === 'failed';
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Moves the runs of the new execution system from step to step. For each run one change at a time: read the rows, decide,
 * write in one transaction, and only then ask the partner.
 */
export class StepRunner {
  private locks = new KeyedMutex();
  private rows: SqliteRunStepRepository;
  private store: SqliteStepsRunStore;

  constructor(private db: SqliteDatabase, private runtime: StepRuntime) {
    this.rows = new SqliteRunStepRepository(db);
    this.store = new SqliteStepsRunStore(db);
  }

  /** Starts what can be started. Calling it again asks nothing twice. */
  async begin(run: RunRef): Promise<void> {
    await this.turn(run, () => this.advance(run));
  }

  async onEnd(stepRowId: number, end: StepEnd): Promise<void> {
    const run = this.runOfRow(stepRowId);
    await this.turn(run, () => this.recordEnd(run, stepRowId, end));
  }

  /** `rowIds` are the rows the person was shown: the decision is for exactly those. */
  async confirm(
    run: RunRef,
    target: { stepId: string; attempt: number; rowIds: readonly number[] },
    decision: ConfirmDecision,
  ): Promise<void> {
    await this.turn(run, () => {
      const outdated = new StepRequestOutdatedError('confirm_outdated', `Step "${target.stepId}" no longer waits for this confirmation`);
      if (!this.store.isActive(run)) throw outdated;
      if (!this.store.snapshot(run)) {
        throw new StepRequestOutdatedError('snapshot_mismatch', `The snapshot of run ${run.runId} cannot be trusted`);
      }
      const own = this.rows.list(run.runId).filter((row) => row.stepId === target.stepId);
      const attempt = own.filter((row) => row.attempt === target.attempt);
      const waiting = attempt.filter((row) => row.state === 'confirm');
      const superseded = own.some((row) => row.attempt > target.attempt);
      const asShown = waiting.length === target.rowIds.length && waiting.every((row) => target.rowIds.includes(row.id));
      if (superseded || waiting.length === 0 || !asShown || attempt.some((row) => row.state === 'running')) throw outdated;
      // An approved row keeps its reason: it says the run went on although the step did not succeed.
      for (const row of waiting) this.rows.update(row.id, { state: decision.type === 'approve' ? 'done' : 'cancelled' });
      return this.advance(run, decision.type === 'reject' ? { stepId: target.stepId, comment: decision.comment } : undefined);
    });
  }

  async answer(stepRowId: number, questionId: string, answer: string): Promise<void> {
    if (questionId.startsWith(REQUEST_QUESTION_PREFIX)) {
      throw new StepRequestOutdatedError('answer_in_conversation', 'This request is answered in the conversation of the step');
    }
    const run = this.runOfRow(stepRowId);
    await this.turn(run, () => {
      const pending = this.store.questions(run).find((question) => question.stepRowId === stepRowId);
      if (pending?.questionId !== questionId || !this.store.isActive(run) || this.rows.get(stepRowId)?.state !== 'running') {
        throw new StepRequestOutdatedError('answer_outdated', `Step row ${stepRowId} no longer waits for this answer`);
      }
      // Kept until it is handed over: a hub that goes away in between leaves what was to be said.
      const deliveringAnswer = JSON.stringify({ question: pending.text, answer });
      this.rows.update(stepRowId, { answeredQuestionId: questionId, deliveringAnswer });
      this.dropQuestion(run, stepRowId);
      this.publishStatus(run);
      return [];
    });
    let failure: string | null = null;
    try {
      await this.runtime.answer(stepRowId, questionId, answer);
    } catch (err) {
      failure = `answer_failed: ${messageOf(err)}`;
    }
    if (failure === null && this.rows.get(stepRowId)) {
      await this.turn(run, () => {
        this.rows.markDelivered(stepRowId, questionId);
        return [];
      });
    }
    await this.afterHandover(run, stepRowId, failure);
  }

  /** A question that no longer waits for the run (it was answered where it was asked): the step goes on. */
  async withdrawQuestion(stepRowId: number, questionId: string): Promise<void> {
    const run = this.runOfRow(stepRowId);
    await this.turn(run, () => {
      const pending = this.store.questions(run).some((question) => question.stepRowId === stepRowId && question.questionId === questionId);
      if (!pending || !this.store.isActive(run)) return [];
      this.dropQuestion(run, stepRowId);
      this.publishStatus(run);
      return [];
    });
  }

  /** A run a later one has replaced, or that is no longer going on, only has its partners called off. */
  async stop(run: RunRef): Promise<void> {
    const asked: number[] = [];
    await this.turn(run, () => {
      const active = this.store.isActive(run);
      for (const row of this.rows.list(run.runId)) {
        if (row.state !== 'running' && !(active && row.state === 'confirm')) continue;
        const reason = row.reason === null ? 'stopped_by_user' : `stopped_by_user; ${row.reason}`;
        this.rows.update(row.id, { state: 'cancelled', reason });
        if (row.state === 'running') asked.push(row.id);
      }
      if (active) {
        this.store.setQuestions(run, []);
        this.store.setStatus(run, 'failed');
      }
      return [];
    });
    await Promise.all(asked.map((id) => this.cancel(id)));
  }

  private runOfRow(stepRowId: number): RunRef {
    const row = this.rows.get(stepRowId);
    if (!row) throw new Error(`Step row ${stepRowId} does not exist`);
    return this.store.refOf(row.runId);
  }

  /** `write` runs in one transaction, refused for a run that is not `steps`; what it returns is asked after the lock. */
  private async turn(run: RunRef, write: () => StepStart[]): Promise<void> {
    const starts = await this.locks.withLock(String(run.runId), async () => writeStepsRun(this.db, run, write));
    await Promise.all(starts.map((start) => this.request(run, start)));
  }

  private advance(run: RunRef, sendBack?: SendBack): StepStart[] {
    if (!this.store.isActive(run)) return [];
    const snapshot = this.store.snapshot(run);
    this.store.setHold(run, snapshot ? null : 'snapshot_mismatch');
    if (!snapshot) {
      console.warn(`[steps] run ${run.runId} (task ${run.taskId}) is not moved on: snapshot_mismatch`);
      this.publishStatus(run, 'phase_review');
      return [];
    }
    const actions = decideNext(snapshot.steps, this.rows.list(run.runId));
    const { starts, finished } = applyDecision(this.rows, run, snapshot, actions, sendBack);
    this.publishStatus(run, finished ? 'review' : null);
    return starts;
  }

  private publishStatus(run: RunRef, idle: 'review' | 'phase_review' | null = null): void {
    const hasQuestion = this.store.questions(run).length > 0;
    this.store.setStatus(run, runStatus(this.rows.list(run.runId), hasQuestion, idle));
  }

  private recordEnd(run: RunRef, stepRowId: number, end: StepEnd): StepStart[] {
    const row = this.rows.get(stepRowId);
    if (!row) return [];
    if (row.state !== 'running') {
      this.recordLateEnd(row, end);
      return [];
    }
    if (end.outcome === 'question') {
      if (end.questionId !== row.answeredQuestionId) this.recordQuestion(run, stepRowId, end.questionId, end.question);
      return [];
    }
    this.dropQuestion(run, stepRowId);
    const change = changeFor(end, row, this.store.snapshot(run));
    // A row being given up says why already. A result takes the place of that; a report that none came is added to it.
    const reason = [isResult(end) ? null : row.reason, change.reason ?? null].filter((part) => part !== null).join('; ') || null;
    this.rows.update(stepRowId, { ...change, reason, ...(isResult(end) && { ended: true }) });
    return this.advance(run);
  }

  /**
   * What arrives for a row that no longer waits for it (stopped, given up or sent back before a result came): added to the
   * row for a person to see, and nothing follows from it.
   */
  private recordLateEnd(row: StepRow, end: StepEnd): void {
    if (row.endedAt !== null || end.outcome === 'question') return;
    const result = end.reason === null ? end.outcome : `${end.outcome}: ${end.reason}`;
    // Heard of before (a result is known by `endedAt`). The report's own text may hold the separator, so it is looked for whole.
    if (!isResult(end) && row.reason !== null && `; ${row.reason};`.includes(`; ${result};`)) return;
    const reason = row.reason === null ? result : `${row.reason}; ${result}`;
    const summary = 'summary' in end ? end.summary : undefined;
    this.rows.update(row.id, { reason, summary, ...(isResult(end) && { ended: true }) });
  }

  private recordQuestion(run: RunRef, stepRowId: number, questionId: string, text: string): void {
    if (!this.store.isActive(run)) return;
    const others = this.store.questions(run).filter((question) => question.stepRowId !== stepRowId);
    this.store.setQuestions(run, [...others, { stepRowId, questionId, text, type: 'text' }]);
    this.publishStatus(run);
  }

  private dropQuestion(run: RunRef, stepRowId: number): void {
    this.store.setQuestions(run, this.store.questions(run).filter((question) => question.stepRowId !== stepRowId));
  }

  private async request(run: RunRef, start: StepStart): Promise<void> {
    // Nothing is awaited between this look and the call: a row stopped before it is not asked.
    if (this.rows.get(start.stepRowId)?.state !== 'running') return;
    let failure: string | null = null;
    try {
      await this.runtime.start(start);
    } catch (err) {
      failure = `start_failed: ${messageOf(err)}`;
    }
    await this.afterHandover(run, start.stepRowId, failure);
  }

  private async afterHandover(run: RunRef, stepRowId: number, failure: string | null): Promise<void> {
    const row = this.rows.get(stepRowId);
    // Stopped, or gone with its task, while a request or an answer was being handed over: an earlier cancel may have come
    // before the partner knew of it, and a failed handover may have left something running.
    if (!row || row.state === 'cancelled') await this.cancel(stepRowId);
    else if (failure !== null) await this.giveUp(run, stepRowId, failure);
  }

  /**
   * A request or an answer could not be handed over: what the partner began is cancelled first, then a person decides, so
   * that a step sent back never runs beside the partner before it.
   */
  private async giveUp(run: RunRef, stepRowId: number, reason: string): Promise<void> {
    if (this.rows.get(stepRowId)?.state !== 'running') return;
    let cancelFailure: string | null;
    try {
      // Before the cancel: what the partner reports when it is called off must not be all that is left to read.
      await this.turn(run, () => {
        if (this.rows.get(stepRowId)?.state === 'running') this.rows.update(stepRowId, { reason });
        return [];
      });
    } finally {
      cancelFailure = await this.cancel(stepRowId);
    }
    // Ended, stopped or gone while it was being cancelled.
    if (this.rows.get(stepRowId)?.state !== 'running') return;
    await this.turn(run, () => {
      if (this.rows.get(stepRowId)?.state !== 'running') return [];
      this.dropQuestion(run, stepRowId);
      const full = cancelFailure === null ? reason : `${reason}; cancel_failed: ${cancelFailure}`;
      this.rows.update(stepRowId, { state: 'confirm', reason: full });
      return this.advance(run);
    });
  }

  /** The message of a failed cancel, or null. */
  private async cancel(stepRowId: number): Promise<string | null> {
    try {
      await this.runtime.cancel(stepRowId);
      return null;
    } catch (err) {
      console.warn(`[steps] step row ${stepRowId} could not be cancelled: ${messageOf(err)}`);
      return messageOf(err);
    }
  }
}
