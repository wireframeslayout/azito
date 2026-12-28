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
import type { StepEnd, StepRuntime, StepStart } from './StepRuntime';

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

  async confirm(run: RunRef, target: { stepId: string; attempt: number }, decision: ConfirmDecision): Promise<void> {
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
      if (superseded || waiting.length === 0 || attempt.some((row) => row.state === 'running')) throw outdated;
      // An approved row keeps its reason: it says the run went on although the step did not succeed.
      for (const row of waiting) this.rows.update(row.id, { state: decision.type === 'approve' ? 'done' : 'cancelled' });
      return this.advance(run, decision.type === 'reject' ? { stepId: target.stepId, comment: decision.comment } : undefined);
    });
  }

  async answer(stepRowId: number, answer: string): Promise<void> {
    const run = this.runOfRow(stepRowId);
    await this.turn(run, () => {
      const asked = this.store.questions(run).some((question) => question.stepRowId === stepRowId);
      if (!asked || !this.store.isActive(run) || this.rows.get(stepRowId)?.state !== 'running') {
        throw new StepRequestOutdatedError('answer_outdated', `Step row ${stepRowId} no longer waits for an answer`);
      }
      this.dropQuestion(run, stepRowId);
      this.publishStatus(run);
      return [];
    });
    try {
      await this.runtime.answer(stepRowId, answer);
    } catch (err) {
      await this.giveUp(run, stepRowId, `answer_failed: ${messageOf(err)}`);
    }
  }

  async stop(run: RunRef): Promise<void> {
    const asked: number[] = [];
    await this.turn(run, () => {
      if (!this.store.isActive(run)) return [];
      for (const row of this.rows.list(run.runId)) {
        if (row.state !== 'running' && row.state !== 'confirm') continue;
        const reason = row.reason === null ? 'stopped_by_user' : `stopped_by_user; ${row.reason}`;
        this.rows.update(row.id, { state: 'cancelled', reason });
        if (row.state === 'running') asked.push(row.id);
      }
      this.store.setQuestions(run, []);
      this.store.setStatus(run, 'failed');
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
    if (!snapshot) {
      console.warn(`[steps] run ${run.runId} (task ${run.taskId}) is not moved on: snapshot_mismatch`);
      this.store.setStatus(run, 'phase_review');
      return [];
    }
    const actions = decideNext(snapshot.steps, this.rows.list(run.runId));
    const { starts, finished } = applyDecision(this.rows, run, snapshot, actions, sendBack);
    this.publishStatus(run, finished);
    return starts;
  }

  private publishStatus(run: RunRef, finished = false): void {
    const hasQuestion = this.store.questions(run).length > 0;
    this.store.setStatus(run, runStatus(this.rows.list(run.runId), hasQuestion, finished));
  }

  private recordEnd(run: RunRef, stepRowId: number, end: StepEnd): StepStart[] {
    const row = this.rows.get(stepRowId);
    if (row?.state === 'cancelled') this.recordLateEnd(row, end);
    if (row?.state !== 'running') return [];
    if (end.outcome === 'question') {
      this.recordQuestion(run, stepRowId, end.question);
      return [];
    }
    this.dropQuestion(run, stepRowId);
    this.rows.update(stepRowId, { ...changeFor(end, row, this.store.snapshot(run)), ended: true });
    return this.advance(run);
  }

  /** The end of a request a person has stopped: kept on its row, and nothing follows from it. */
  private recordLateEnd(row: StepRow, end: StepEnd): void {
    if (row.endedAt !== null || end.outcome === 'question') return;
    const result = end.reason === null ? end.outcome : `${end.outcome}: ${end.reason}`;
    const summary = 'summary' in end ? end.summary : undefined;
    this.rows.update(row.id, { reason: `${row.reason}; ${result}`, summary, ended: true });
  }

  private recordQuestion(run: RunRef, stepRowId: number, text: string): void {
    if (!this.store.isActive(run)) return;
    const others = this.store.questions(run).filter((question) => question.stepRowId !== stepRowId);
    this.store.setQuestions(run, [...others, { stepRowId, text, type: 'text' }]);
    this.publishStatus(run);
  }

  private dropQuestion(run: RunRef, stepRowId: number): void {
    this.store.setQuestions(run, this.store.questions(run).filter((question) => question.stepRowId !== stepRowId));
  }

  private async request(run: RunRef, start: StepStart): Promise<void> {
    // Nothing is awaited between this look and the call: a row stopped before it is not asked.
    if (this.rows.get(start.stepRowId)?.state !== 'running') return;
    try {
      await this.runtime.start(start);
    } catch (err) {
      await this.giveUp(run, start.stepRowId, `start_failed: ${messageOf(err)}`);
      return;
    }
    // Stopped while it was being handed over: the cancel may have come before the partner knew the request.
    if (this.rows.get(start.stepRowId)?.state === 'cancelled') await this.cancel(start.stepRowId);
  }

  /** A request or an answer could not be handed over: a person decides, and whatever the partner began is cancelled. */
  private async giveUp(run: RunRef, stepRowId: number, reason: string): Promise<void> {
    let givenUp = false;
    await this.turn(run, () => {
      if (this.rows.get(stepRowId)?.state !== 'running') return [];
      this.dropQuestion(run, stepRowId);
      this.rows.update(stepRowId, { state: 'confirm', reason, ended: true });
      givenUp = true;
      return this.advance(run);
    });
    if (givenUp) await this.cancel(stepRowId);
  }

  private async cancel(stepRowId: number): Promise<void> {
    try {
      await this.runtime.cancel(stepRowId);
    } catch (err) {
      console.warn(`[steps] step row ${stepRowId} could not be cancelled: ${messageOf(err)}`);
    }
  }
}
