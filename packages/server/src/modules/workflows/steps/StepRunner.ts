import { prOtherBaseReason } from '@azito/shared';
import type { SqliteDatabase } from '../../../shared/db/Database';
import type { TreeState } from '../../git/readTreeState';
import type { TaskStatus } from '../../tasks/TaskStatus';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { RunRef } from '../../runs/Run';
import { writeStepsRun } from '../../runs/runWrite';
import { STOPPED_BY_PERSON } from '../../../shared/db/stoppedByPerson';
import type { SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { applyDecision, type SendBack } from './applyDecision';
import { approval, canRecheck, pushes, type ConfirmDecision } from './approval';
import { PushChecks } from './PushChecks';
import { decidePush, type PushDecision, type PushLack, type PushVerdict } from './pushVerdict';
import { setRunPullRequest } from './recordPullRequest';
import { decideNext } from './decideNext';
import { StepRequestOutdatedError } from './errors';
import { planRecovery, type RecoveryPlan } from './recovery/planRecovery';
import { runStatus } from './runStatus';
import { agentPart, hubPart, renderReason, type ReasonPart } from './reasonParts';
import { SqliteRunStepRepository, type StepRowChange } from './SqliteRunStepRepository';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';
import { writesFiles } from './stepKinds';
import type { StepRow } from './StepRow';
import { confirmRev, previousSummaries, questionRev } from './waitingRev';
import { SqliteRunItemRepository } from '../batch/SqliteRunItemRepository';
import { isBatchStart, REQUEST_QUESTION_PREFIX, type PartnerStart, type StepEnd, type StepRuntime, type TreeReport, type PushAsked } from './StepRuntime';

/** The question that was answered, and what the person had read with it (`questionRev`) when that is known. */
export interface ShownQuestion {
  questionId: string;
  rev?: string;
}

/** The confirmation a person was shown: the decision is for exactly these rows, and for this `rev` of them. */
export interface ConfirmTarget {
  stepId: string;
  attempt: number;
  rowIds: readonly number[];
  rev?: string;
}

/** How long a stop waits for what is still being asked of a partner before it says what is left. */
const ASKED_WAIT_MS = 30_000;

type FinalEnd = Exclude<StepEnd, { outcome: 'question' }>;

function changeFor(end: FinalEnd, row: StepRow, snapshot: WorkflowRunSnapshot | null): StepRowChange {
  const summary = 'summary' in end ? end.summary : undefined;
  if (!snapshot) return { state: 'confirm', reason: [hubPart('snapshot_mismatch')], summary };
  if (end.outcome === 'failed') return { state: 'failed', reason: partsOfEnd(end), summary };
  if (end.outcome !== 'done') return { state: 'confirm', reason: partsOfEnd(end) };
  const step = snapshot.steps.find((s) => s.id === row.stepId)!;
  const state = step.confirm ? 'confirm' : 'done';
  // What the hub says of a batch it finished stays with the row: a partner's `done` carries no reason worth keeping.
  if (step.kind === 'threads') return { state, summary, reason: end.reason === null ? [] : [hubPart(end.reason)] };
  if (step.kind !== 'evaluate') return { state, summary };
  // Without an answer every step that asks for one would be skipped: a person gives it.
  if (end.choice === null || !step.choices.includes(end.choice)) return { state: 'confirm', reason: [hubPart('invalid_choice')], summary };
  return { state, summary, choice: end.choice };
}

/** What an end says of why, as it is written on a row that is given nothing else for it. */
function partsOfEnd(end: Exclude<StepEnd, { outcome: 'question' }>): ReasonPart[] {
  if (end.outcome === 'failed') return end.reason === null ? [] : [agentPart(end.reason)];
  // Of a `done`, only one that came late says why: its words are the partner's.
  if (end.outcome === 'done') return [{ hub: 'done', agent: end.reason }];
  return [{ hub: end.reason === null ? end.outcome : `${end.outcome}: ${end.reason}`, agent: end.agentText ?? null }];
}

/** An end that is the partner's own result, not a report that none came. */
function isResult(end: StepEnd): boolean {
  return end.outcome === 'done' || end.outcome === 'failed';
}

/** The worktree was compared at the end of the last read-only step; `report` is what came of it, or null. */
interface TreeLook {
  report: TreeReport | null;
}

/** What the comparison has to say of files, for the row it was made at the end of. */
function filesOfLook(look: TreeLook | null): StepRowChange {
  const report = look?.report;
  return report && Object.keys(report.files).length > 0 ? { files: report.files, untrackedFiles: report.untracked } : {};
}

/**
 * What a look at a push has to say of files: what it did not come across is not there. One that could not tell leaves what
 * was there.
 */
function filesOfCheck(verdict: PushVerdict): StepRowChange {
  if (verdict.found) return { files: verdict.found.files, untrackedFiles: verdict.found.untracked };
  return verdict.type === 'unverifiable' ? {} : { files: null, untrackedFiles: null };
}

/** Marks what a person approves as seen by them: its untracked files do not stop the run again. */
function approvedChanges(row: StepRow | undefined): StepRowChange {
  const changed = row?.files?.changed;
  return changed ? { files: { ...row!.files, changed: { ...changed, approved: true } } } : {};
}

/** The run was stopped, or the hub is stopping, while the worktree was being compared: nothing follows from that end. */
const CALLED_OFF = 'called_off';

const isReadOnly = (snapshot: WorkflowRunSnapshot, stepId: string): boolean => !writesFiles(snapshot.steps.find((step) => step.id === stepId)!);

const describeRow = (stepId: string, sessionNumber: number | null, why: string): string => (
  `step "${stepId}"${sessionNumber === null ? '' : ` (W-${sessionNumber})`}: ${why}`
);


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
  private items: SqliteRunItemRepository;
  /** Rows something is being asked about now: a recovery leaves them to whoever asks. */
  private handing = new Set<number>();
  private closed = false;
  /** By run: the comparison of the worktree under way, which a stop does not wait for. */
  private looks = new Map<number, AbortController>();
  private stopping = new Set<number>();
  /** By run: the stop under way, which another call for it waits for too. */
  private stops = new Map<number, Promise<string[]>>();
  /** Outside the run's lock: a check takes a while, and what else the run is told is not held up by it. */
  private checks = new PushChecks();
  /** By row: what is being asked of its partner now. */
  private asks = new Map<number, Promise<void>>();

  /**
   * `changed` is told after anything is written: what waits for a person may be different. `moved` is the run's status when
   * the write changed it, else null.
   */
  constructor(private db: SqliteDatabase, private runtime: StepRuntime, private changed: (run: RunRef, moved: TaskStatus | null) => void) {
    this.rows = new SqliteRunStepRepository(db);
    this.store = new SqliteStepsRunStore(db);
    this.items = new SqliteRunItemRepository(db);
  }

  /** Starts what can be started. Calling it again asks nothing twice. */
  async begin(run: RunRef): Promise<void> {
    await this.turn(run, () => this.advance(run));
  }

  /** As `begin`, but resolves once the rows are written: what is asked of the partners is not waited for. */
  async kickoff(run: RunRef): Promise<void> {
    const starts = await this.locked(run, () => this.advance(run));
    for (const start of starts ?? []) this.launch(this.request(run, start), start.stepRowId);
  }

  /**
   * Takes the run up after a restart of the hub. Resolves once it is decided what to do about each row; what is asked of
   * the conversations is not waited for, as a place for one may be waited for without end.
   */
  async recover(run: RunRef): Promise<void> {
    let plan: RecoveryPlan = { restarts: [], resumes: [], giveUps: [], stops: [], checks: [] };
    const starts = await this.locked(run, () => {
      const active = this.store.isActive(run);
      plan = planRecovery({
        run,
        rows: this.rows.list(run.runId),
        active,
        snapshot: active ? this.store.snapshot(run) : null,
        questions: this.store.questions(run),
        decide: (found) => this.runtime.decideRecovery(found),
        isHanding: (rowId) => this.handing.has(rowId),
        stopPending: this.rows.stopPending(run.runId),
      });
      return [...plan.restarts, ...(active ? this.advance(run) : [])];
    }) ?? [];
    for (const start of starts) this.launch(this.request(run, start), start.stepRowId);
    for (const { rowId, restored } of plan.resumes) {
      const ask = () => this.runtime.resume(rowId, restored);
      this.launch(this.handOver(run, rowId, 'resume_failed', ask, this.rows.get(rowId)!.answeredQuestionId), rowId);
    }
    for (const { rowId, reason } of plan.giveUps) this.launch(this.giveUp(run, rowId, reason), rowId);
    for (const rowId of plan.stops) this.launch(this.cancel(rowId), rowId);
    for (const rowId of plan.checks) this.launch(this.check(run, rowId), rowId);
  }

  /**
   * A run that could not be taken up: its running rows are left to a person. Not waited for, as in `recover`: what follows
   * from a row given up may wait for a place.
   */
  abandon(run: RunRef, reason: string): void {
    for (const row of this.rows.list(run.runId)) {
      if (row.state === 'running') this.launch(this.giveUp(run, row.id, `recovery_failed: ${reason}`), row.id);
    }
  }

  /** The hub stops: from here on nothing is written or called off, so that what failed because of the stop is not kept. */
  close(): void {
    this.closed = true;
    for (const look of this.looks.values()) look.abort();
    this.checks.abortAll();
  }

  async onEnd(stepRowId: number, end: StepEnd): Promise<void> {
    const run = this.runOfRow(stepRowId);
    await this.turnAfter(run, async () => {
      const look = end.outcome === 'question' ? null : await this.lookAtTree(run, stepRowId);
      if (end.outcome !== 'question' && look !== CALLED_OFF && this.rows.get(stepRowId)?.state === 'running') {
        await this.runtime.ending(run, stepRowId);
      }
      return () => (look === CALLED_OFF ? [] : this.recordEnd(run, stepRowId, end, look));
    });
    if (end.outcome !== 'question') void this.releaseEnded([stepRowId]);
    if (this.awaitsCheck(stepRowId)) await this.check(run, stepRowId);
  }

  async confirm(run: RunRef, target: ConfirmTarget, decision: ConfirmDecision): Promise<void> {
    await this.turnAfter(run, () => this.decision(run, target, decision, null));
    void this.releaseEnded(target.rowIds);
    await Promise.all(target.rowIds.filter((id) => this.awaitsCheck(id)).map((id) => this.check(run, id)));
  }

  /**
   * As `confirm`, but resolves once the decision is written: what follows from it is not waited for. The same `answerId`
   * again writes nothing. Throws when the hub is stopping, as nothing was written.
   */
  async decide(run: RunRef, target: ConfirmTarget, decision: ConfirmDecision, answerId: string): Promise<void> {
    const starts = await this.lockedAfter(run, () => this.decision(run, target, decision, answerId));
    if (!starts) throw new Error('The hub is stopping: the decision was not written');
    void this.releaseEnded(target.rowIds);
    for (const start of starts) this.launch(this.request(run, start), start.stepRowId);
    for (const id of target.rowIds) if (this.awaitsCheck(id)) this.launch(this.check(run, id), id);
  }

  /** A partner may end itself, or a person may finish a waiting confirmation; both release through the same gate. */
  private async releaseEnded(rowIds: readonly number[]): Promise<void> {
    if (this.closed) return;
    const ended = rowIds.filter((id) => this.rows.get(id)?.state !== 'running' && this.rows.get(id)?.state !== 'confirm');
    await Promise.all(ended.map((id) => this.runtime.releaseAfterStep(id)
      .catch((err) => console.warn(`[steps] step row ${id} was not released: ${messageOf(err)}`))));
  }

  async answer(stepRowId: number, questionId: string, answer: string): Promise<void> {
    const handover = await this.writeAnswer(stepRowId, { questionId }, answer, null);
    await handover?.();
  }

  /** As `answer`, under the same rules as `decide`. */
  async takeAnswer(stepRowId: number, shown: ShownQuestion, answer: string, answerId: string): Promise<void> {
    const handover = await this.writeAnswer(stepRowId, shown, answer, answerId);
    if (!handover) throw new Error('The hub is stopping: the answer was not written');
    this.launch(handover(), stepRowId);
  }

  /**
   * The write of a decision. A change that is approved while other read-only steps run becomes what they are compared with,
   * so the worktree is read first. Called inside the run's lock.
   */
  private async decision(
    run: RunRef, target: ConfirmTarget, decision: ConfirmDecision, answerId: string | null,
  ): Promise<() => PartnerStart[]> {
    for (const id of this.rows.stopPending(run.runId).filter((pending) => target.rowIds.includes(pending))) {
      const why = await this.cancel(id);
      // Going on would put the next step beside a partner that may still be at work in the same folder.
      if (why !== null) throw new StepRequestOutdatedError('partner_still_running', `The partner of step "${target.stepId}" has not stopped: ${why}`);
    }
    const flagged = this.store.readOnlyBaseline(run)?.flagged ?? [];
    const snapshot = this.store.snapshot(run);
    const retake = decision.type === 'approve' && target.rowIds.some((id) => flagged.includes(id))
      && snapshot !== null && this.hasRunningReadOnly(run, snapshot);
    const now = retake ? await this.calledOffByStop(run, (calledOff) => this.runtime.treeNow(run, calledOff)) : null;
    return () => this.writeDecision(run, target, decision, answerId, now === CALLED_OFF ? null : now);
  }

  private writeDecision(
    run: RunRef, target: ConfirmTarget, decision: ConfirmDecision, answerId: string | null, now: TreeState | null,
  ): PartnerStart[] {
    const all = this.rows.list(run.runId);
    const own = all.filter((row) => row.stepId === target.stepId);
    const attempt = own.filter((row) => row.attempt === target.attempt);
    // Written before: also for a run that has finished meanwhile, or a push that was looked at again and waits once more.
    if (answerId !== null && attempt.some((row) => row.decisionAnswerId === answerId)) return [];
    const outdated = new StepRequestOutdatedError('confirm_outdated', `Step "${target.stepId}" no longer waits for this confirmation`);
    if (!this.store.isActive(run)) throw outdated;
    const snapshot = this.store.snapshot(run);
    if (!snapshot) {
      throw new StepRequestOutdatedError('snapshot_mismatch', `The snapshot of run ${run.runId} cannot be trusted`);
    }
    const waiting = attempt.filter((row) => row.state === 'confirm');
    const superseded = own.some((row) => row.attempt > target.attempt);
    const step = snapshot.steps.find((s) => s.id === target.stepId)!;
    const asShown = waiting.length === target.rowIds.length && waiting.every((row) => target.rowIds.includes(row.id))
      && (target.rev === undefined || target.rev === confirmRev(waiting, previousSummaries(snapshot, step, all)));
    if (superseded || waiting.length === 0 || !asShown || attempt.some((row) => row.state === 'running')) throw outdated;
    // Asked again, the step would take sub-threads in a second time.
    if (decision.type === 'reject' && step.kind === 'threads' && this.items.hasDone(run.runId, step.id)) {
      throw new StepRequestOutdatedError('batch_cannot_redo', `Step "${step.id}" has merged sub-threads already: it cannot be sent back`);
    }
    const changes = this.changesOf(step, waiting, decision);
    for (const [id, change] of changes) this.rows.update(id, { ...change, decisionAnswerId: answerId ?? undefined });
    this.forgetBaseline(run, snapshot, decision.type === 'approve' ? waiting : [], now);
    return this.advance(run, decision.type === 'reject' ? { stepId: target.stepId, comment: decision.comment } : undefined);
  }

  private changesOf(step: SnapshotStep, waiting: StepRow[], decision: ConfirmDecision): Array<[number, StepRowChange]> {
    if (decision.type === 'reject') return waiting.map((row) => [row.id, { state: 'cancelled' }]);
    if (decision.type === 'recheck') {
      if (!canRecheck(step, waiting)) {
        throw new StepRequestOutdatedError('nothing_to_recheck', `Step "${step.id}" has no push to look at again`);
      }
      // The agent is not told again: the person looks at what is found.
      return waiting.map((row) => [row.id, { state: 'running', reason: [], pushCheck: 'checking', pushTold: 1 }]);
    }
    // An approved row keeps its reason: it says the run went on although the step did not succeed.
    const unchecked = canRecheck(step, waiting);
    return approval(step, waiting, decision.choice).map(([id, change]) => [id, {
      ...change, ...(unchecked && { pushCheck: 'accepted_unchecked' as const }), ...approvedChanges(waiting.find((row) => row.id === id)),
    }]);
  }

  /** What hands the written answer over (nothing for one taken before), or null when the hub is stopping. */
  private async writeAnswer(
    stepRowId: number, { questionId, rev }: ShownQuestion, answer: string, answerId: string | null,
  ): Promise<(() => Promise<void>) | null> {
    if (questionId.startsWith(REQUEST_QUESTION_PREFIX)) {
      throw new StepRequestOutdatedError('answer_in_conversation', 'This request is answered in the conversation of the step');
    }
    const run = this.runOfRow(stepRowId);
    let takenBefore = false;
    const written = await this.locked(run, () => {
      const row = this.rows.get(stepRowId);
      const pending = this.store.questions(run).find((question) => question.stepRowId === stepRowId);
      takenBefore = answerId !== null && row?.decisionAnswerId === answerId && pending?.questionId !== questionId;
      if (takenBefore) return [];
      if (pending?.questionId !== questionId || !this.store.isActive(run) || row?.state !== 'running') {
        throw new StepRequestOutdatedError('answer_outdated', `Step row ${stepRowId} no longer waits for this answer`);
      }
      const snapshot = answerId === null ? null : this.store.snapshot(run);
      if (answerId !== null && !snapshot) {
        throw new StepRequestOutdatedError('snapshot_mismatch', `The snapshot of run ${run.runId} cannot be trusted`);
      }
      // What the person read, also of the steps before, may have changed while this waited for the run's lock.
      if (snapshot && rev !== undefined) {
        const step = snapshot.steps.find((s) => s.id === row.stepId)!;
        if (rev !== questionRev(questionId, pending.text, previousSummaries(snapshot, step, this.rows.list(run.runId)))) {
          throw new StepRequestOutdatedError('answer_outdated', `Step row ${stepRowId} is not as it was shown`);
        }
      }
      // Kept until it is handed over: a hub that goes away in between leaves what was to be said.
      const deliveringAnswer = JSON.stringify({ question: pending.text, answer });
      this.rows.update(stepRowId, { answeredQuestionId: questionId, deliveringAnswer, decisionAnswerId: answerId ?? undefined });
      this.dropQuestion(run, stepRowId);
      this.publishStatus(run);
      this.handing.add(stepRowId);
      return [];
    });
    if (!written) return null;
    if (takenBefore) return async () => undefined;
    return async () => {
      try {
        await this.handOver(run, stepRowId, 'answer_failed', () => this.runtime.answer(stepRowId, questionId, answer), questionId);
      } finally {
        this.handing.delete(stepRowId);
      }
    };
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

  /**
   * A run a later one has replaced, or that is no longer going on, only has its partners called off. Resolves with what
   * of the run is not known to have stopped: empty when all of it is. Calling it again asks those once more.
   */
  stop(run: RunRef): Promise<string[]> {
    const under = this.stops.get(run.runId);
    if (under) return under;
    const stopped = this.stopNow(run).finally(() => this.stops.delete(run.runId));
    this.stops.set(run.runId, stopped);
    return stopped;
  }

  /** Whether a stop of the run is under way. */
  isStopping(run: RunRef): boolean {
    return this.stops.has(run.runId);
  }

  /** As `stop`, once more after what was still being asked of a partner has been answered, or a while has passed. */
  async stopAndSettle(run: RunRef): Promise<string[]> {
    // Taken before the stop lets go of them: their git may still be reading the worktree.
    const checking = this.checks.pendingOf(run.runId);
    const left = await this.stop(run);
    const asked = left.length === 0 ? [] : this.rows.list(run.runId).flatMap((row) => this.asks.get(row.id) ?? []);
    if (checking.length === 0 && asked.length === 0) return left;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...checking, ...asked]), new Promise((resolve) => { timer = setTimeout(resolve, ASKED_WAIT_MS); })]);
    clearTimeout(timer);
    return left.length === 0 ? left : this.stop(run);
  }

  /** Stops every run of the task; resolves with what is not known to have stopped. */
  async stopTask(taskId: number): Promise<string[]> {
    const left = await Promise.all(this.store.runsOf(taskId).map((run) => this.stopAndSettle(run)));
    return left.flat();
  }

  /**
   * As `stopTask`, before the task's worktree is removed: once all has stopped, its partners' idle processes are ended.
   * One that does not end keeps the folder, which the removal then says.
   */
  async stopAndLetGo(taskId: number): Promise<string[]> {
    const left = await this.stopTask(taskId);
    if (left.length > 0) return left;
    for (const run of this.store.runsOf(taskId)) {
      for (const row of this.rows.list(run.runId)) {
        await this.runtime.release(row.id).catch((err) => console.warn(`[steps] step row ${row.id} was not let go of: ${messageOf(err)}`));
      }
    }
    return left;
  }

  /**
   * Ends the idle processes of the conversations of a task's finished runs, before their worktree is removed. False when one
   * of them is not at rest: something was said to it since, or it waits for someone.
   */
  async letGoFinished(taskId: number): Promise<boolean> {
    for (const run of this.store.runsOf(taskId)) {
      for (const row of this.rows.list(run.runId)) {
        const letGo = await this.runtime.letGoAtRest(row.id).catch((err: unknown) => {
          // A process that could not be ended is one still at work.
          console.warn(`[steps] step row ${row.id} was not let go of: ${messageOf(err)}`);
          return false;
        });
        if (!letGo) return false;
      }
    }
    return true;
  }

  atWorkOn(serverName: string): boolean {
    return this.store.atWorkOn(serverName);
  }

  /** As `stopTask`, for every task of a project. */
  async stopProject(projectId: number): Promise<string[]> {
    const left = await Promise.all(this.store.tasksOfProject(projectId).map((taskId) => this.stopTask(taskId)));
    return left.flat();
  }

  /**
   * What of the task's runs may still be at work: a stop that was not seen through, which a restart of the hub does not
   * forget, or a conversation of a called-off step that is at that step's work now.
   */
  unstopped(taskId: number): string[] {
    return this.store.calledOffRows(taskId)
      .filter((row) => row.pending === 1 || this.runtime.isBusy(row.rowId))
      .map((row) => describeRow(row.stepId, row.sessionNumber, 'not known to have stopped'));
  }

  private async stopNow(run: RunRef): Promise<string[]> {
    this.stopping.add(run.runId);
    this.looks.get(run.runId)?.abort();
    this.checks.abortRun(run.runId);
    /** Rows that were waiting for a person: no partner of theirs is at work, and theirs may be let go of at once. */
    const waited: number[] = [];
    await this.turn(run, () => {
      const active = this.store.isActive(run);
      for (const row of this.rows.list(run.runId)) {
        if (row.state !== 'running' && !(active && row.state === 'confirm')) continue;
        if (row.state === 'confirm') waited.push(row.id);
        const reason = [hubPart(STOPPED_BY_PERSON), ...this.rows.reasonParts(row.id)];
        this.rows.update(row.id, { state: 'cancelled', reason });
        // With the row, so that a hub that goes away before the partner has stopped does not take it to have.
        if (row.state === 'running') this.rows.setStopPending(row.id, true);
      }
      if (active) {
        this.store.setQuestions(run, []);
        this.store.setStatus(run, 'failed');
      }
      return [];
    }).finally(() => this.stopping.delete(run.runId));
    // Beside each other: a process slow to end must not hold up the stop of a partner at work.
    const [left] = await Promise.all([
      Promise.all(this.rows.stopPending(run.runId).map(async (id) => {
        const why = await this.cancel(id);
        const row = this.rows.get(id);
        return why === null || !row ? null : describeRow(row.stepId, this.store.sessionNumberOfRow(id), why);
      })),
      this.releaseEnded(waited),
    ]);
    // Told again once partners are seen to have stopped: what waits for that need not look for itself.
    if (!this.closed && left.some((said) => said === null)) this.changed(run, null);
    return left.filter((said) => said !== null);
  }

  private runOfRow(stepRowId: number): RunRef {
    const row = this.rows.get(stepRowId);
    if (!row) throw new Error(`Step row ${stepRowId} does not exist`);
    return this.store.refOf(row.runId);
  }

  private async turn(run: RunRef, write: () => PartnerStart[]): Promise<void> {
    await this.turnAfter(run, async () => write);
  }

  private async turnAfter(run: RunRef, look: () => Promise<() => PartnerStart[]>): Promise<void> {
    const starts = await this.lockedAfter(run, look) ?? [];
    await Promise.all(starts.map((start) => this.request(run, start)));
  }

  /**
   * `write` runs in one transaction, refused for a run that is not `steps`; what it returns is asked after the lock. Null
   * when the hub is stopping and nothing was written.
   */
  private async locked(run: RunRef, write: () => PartnerStart[]): Promise<PartnerStart[] | null> {
    return this.lockedAfter(run, async () => write);
  }

  /** As `locked`; `look` reads what the write rests on while no other change of the run can come between. */
  private async lockedAfter(run: RunRef, look: () => Promise<() => PartnerStart[]>): Promise<PartnerStart[] | null> {
    return this.locks.withLock(String(run.runId), async () => {
      if (this.closed) return null;
      const write = await look();
      if (this.closed) return null;
      const before = this.store.status(run);
      const starts = writeStepsRun(this.db, run, write);
      const after = this.store.status(run);
      // Taken before the lock is let go of: a recovery that follows does not ask them again.
      for (const start of starts) this.handing.add(start.stepRowId);
      this.changed(run, after === before ? null : after);
      return starts;
    });
  }

  private launch(work: Promise<unknown>, stepRowId: number): void {
    this.handing.add(stepRowId);
    void work.catch((err: unknown) => {
      console.warn(`[steps] step row ${stepRowId} could not be taken up: ${messageOf(err)}`);
    }).finally(() => this.handing.delete(stepRowId));
  }

  private advance(run: RunRef, sendBack?: SendBack): PartnerStart[] {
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
    for (const start of starts) if (isBatchStart(start)) this.runtime.record(start);
    // What a step that writes does is not held against the read-only steps after it.
    if (starts.some((start) => start.writes)) this.store.setReadOnlyBaseline(run, null);
    this.publishStatus(run, finished ? 'review' : null);
    return starts;
  }

  private publishStatus(run: RunRef, idle: 'review' | 'phase_review' | null = null): void {
    const hasQuestion = this.store.questions(run).length > 0;
    this.store.setStatus(run, runStatus(this.rows.list(run.runId), hasQuestion, idle));
  }

  /**
   * Compares the worktree when this row is the last running one of the read-only steps: partners beside each other are
   * compared once, together. Null when it is not, and nothing was looked at. Called inside the run's lock.
   */
  private async lookAtTree(run: RunRef, stepRowId: number): Promise<TreeLook | typeof CALLED_OFF | null> {
    const rows = this.rows.list(run.runId);
    const row = rows.find((other) => other.id === stepRowId);
    if (row?.state !== 'running') return null;
    const snapshot = this.store.snapshot(run);
    if (!snapshot || !isReadOnly(snapshot, row.stepId)) return null;
    if (rows.some((other) => other.id !== stepRowId && other.state === 'running' && isReadOnly(snapshot, other.stepId))) return null;
    return this.calledOffByStop(run, async (calledOff) => ({ report: await this.runtime.treeChanges(run, stepRowId, calledOff) }));
  }

  /** A read of the worktree, which a stop of the run or of the hub does not wait for. */
  private async calledOffByStop<T>(run: RunRef, read: (calledOff: AbortSignal) => Promise<T>): Promise<T | typeof CALLED_OFF> {
    if (this.closed || this.stopping.has(run.runId)) return CALLED_OFF;
    const controller = new AbortController();
    const calledOff = new Promise<typeof CALLED_OFF>((resolve) => controller.signal.addEventListener('abort', () => resolve(CALLED_OFF)));
    this.looks.set(run.runId, controller);
    try {
      return await Promise.race([read(controller.signal), calledOff]);
    } finally {
      this.looks.delete(run.runId);
    }
  }

  private hasRunningReadOnly(run: RunRef, snapshot: WorkflowRunSnapshot): boolean {
    return this.rows.list(run.runId).some((row) => row.state === 'running' && isReadOnly(snapshot, row.stepId));
  }

  /** The baseline stays, for the steps that follow, until a person decides or a step that writes starts. */
  private noteTree(run: RunRef, stepRowId: number, changed: string | null): void {
    const baseline = this.store.readOnlyBaseline(run);
    if (!baseline) return;
    this.store.setReadOnlyBaseline(run, { ...baseline, flagged: changed === null ? [] : [...baseline.flagged, stepRowId] });
  }

  /**
   * A person who decides may have changed the worktree while looking: the next step takes it anew. A change that was found
   * stays held against the steps until it is approved, on every row that found it: sent back, a step is compared with what
   * was there before. Approved while other read-only steps run, what is there now takes the place of the baseline.
   */
  private forgetBaseline(run: RunRef, snapshot: WorkflowRunSnapshot, approved: readonly StepRow[], now: TreeState | null): void {
    const baseline = this.store.readOnlyBaseline(run);
    if (!baseline) return;
    const approvesChange = approved.some((row) => baseline.flagged.includes(row.id));
    if (baseline.flagged.length > 0 && !approvesChange) return;
    if (this.rows.list(run.runId).some((row) => row.state === 'confirm' && baseline.flagged.includes(row.id))) return;
    if (!this.hasRunningReadOnly(run, snapshot)) this.store.setReadOnlyBaseline(run, null);
    else if (approvesChange && now) this.store.setReadOnlyBaseline(run, { ...baseline, state: now, flagged: [] });
  }

  private recordEnd(run: RunRef, stepRowId: number, end: StepEnd, look: TreeLook | null): PartnerStart[] {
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
    const snapshot = this.store.snapshot(run);
    const change = changeFor(end, row, snapshot);
    // A row being given up says why already. A result takes the place of that; a report that none came is added to it.
    const changed = look?.report?.reason ?? null;
    const reason = [
      ...(changed === null ? [] : [hubPart(changed)]), ...(isResult(end) ? [] : this.rows.reasonParts(stepRowId)), ...(change.reason ?? []),
    ];
    // Not done on the partner's word: the row goes on running until the hub has looked.
    if (changed === null && end.outcome === 'done' && snapshot && pushes(snapshot.steps.find((s) => s.id === row.stepId)!)) {
      this.rows.update(stepRowId, { summary: end.summary, reason: [], pushCheck: 'checking', ended: true, ...filesOfLook(look) });
      this.publishStatus(run);
      return [];
    }
    // Files changed by a step that was not to: a person decides before anything follows, a success or a failure alike.
    const state = changed === null ? change.state : 'confirm';
    this.rows.update(stepRowId, { ...change, state, reason, ...(isResult(end) && { ended: true }), ...filesOfLook(look) });
    if (look) this.noteTree(run, stepRowId, changed);
    return this.advance(run);
  }

  private awaitsCheck(stepRowId: number): boolean {
    const row = this.rows.get(stepRowId);
    return row?.state === 'running' && row.pushCheck === 'checking';
  }

  /** Looks whether the push of a row is done and goes on from what is found, unless the row was called off meanwhile. */
  private check(run: RunRef, stepRowId: number): Promise<void> {
    return this.checks.run(run.runId, stepRowId, async (calledOff) => {
      if (this.closed || !this.awaitsCheck(stepRowId)) return;
      const verdict = await this.runtime.checkPush(run, calledOff, this.askedOfPush(run, stepRowId));
      let lacks: PushLack[] | null = null;
      if (calledOff.aborted) return;
      await this.turnAfter(run, async () => {
        const row = this.rows.get(stepRowId);
        if (calledOff.aborted || !row || !this.awaitsCheck(stepRowId)) return () => [];
        const decided = decidePush(verdict, row.pushTold);
        if (decided.type === 'tell') {
          lacks = decided.lacks;
          // Written before it is said: a conversation that is lost then takes no name with it.
          return () => {
            this.rows.update(stepRowId, filesOfCheck(verdict));
            return [];
          };
        }
        await this.runtime.ending(run, stepRowId);
        return () => this.recordCheck(run, stepRowId, decided, filesOfCheck(verdict));
      });
      const toTell = lacks as PushLack[] | null;
      if (toTell) await this.handOver(run, stepRowId, 'push_tell_failed', () => this.runtime.tellMissing(stepRowId, toTell), null);
      else void this.releaseEnded([stepRowId]);
    });
  }

  /** The step began where its first row did: what a row sent back had committed is part of what the step added. */
  private askedOfPush(run: RunRef, stepRowId: number): PushAsked {
    const rows = this.rows.list(run.runId);
    const row = rows.find((other) => other.id === stepRowId)!;
    const first = rows.find((other) => other.stepId === row.stepId && other.pushBase !== null);
    return { told: row.pushTold, since: first?.pushBase ?? null };
  }

  private recordCheck(
    run: RunRef, stepRowId: number, decided: Exclude<PushDecision, { type: 'tell' }>, files: StepRowChange,
  ): PartnerStart[] {
    const row = this.rows.get(stepRowId);
    if (row?.state !== 'running') return [];
    if (decided.type === 'ask') {
      this.rows.update(stepRowId, { state: 'confirm', reason: [hubPart(decided.reason)], pushCheck: null, ...files });
      return this.advance(run);
    }
    const step = this.store.snapshot(run)?.steps.find((s) => s.id === row.stepId);
    // Without the snapshot nobody can say whether the step is to be approved.
    const state = !step || step.confirm ? 'confirm' : 'done';
    this.rows.update(stepRowId, {
      state, pushCheck: decided.pushCheck, ...files, ...(decided.otherBase && { reason: [hubPart(prOtherBaseReason(decided.otherBase))] }),
    });
    if (decided.prUrl !== null) setRunPullRequest(this.db, run, decided.prUrl);
    return this.advance(run);
  }

  /**
   * What arrives for a row that no longer waits for it (stopped, given up or sent back before a result came): added to the
   * row for a person to see, and nothing follows from it.
   */
  private recordLateEnd(row: StepRow, end: StepEnd): void {
    if (row.endedAt !== null || end.outcome === 'question') return;
    const brought = end.outcome === 'failed' ? [{ hub: 'failed', agent: end.reason }] : partsOfEnd(end);
    const result = renderReason(brought);
    // Heard of before (a result is known by `endedAt`). The report's own text may hold the separator, so it is looked for whole.
    if (!isResult(end) && row.reason !== null && `; ${row.reason};`.includes(`; ${result};`)) return;
    const reason = [...this.rows.reasonParts(row.id), ...brought];
    const summary = 'summary' in end ? end.summary : undefined;
    // Kept off a row that can still be approved: an approval must not take an answer the person was not shown.
    const choice = row.state === 'cancelled' && end.outcome === 'done' ? end.choice ?? undefined : undefined;
    this.rows.update(row.id, { reason, summary, choice, ...(isResult(end) && { ended: true }) });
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

  private async request(run: RunRef, start: PartnerStart): Promise<void> {
    try {
      // Nothing is awaited between this look and the call: a row stopped before it is not asked.
      if (this.closed || this.rows.get(start.stepRowId)?.state !== 'running') return;
      await this.handOver(run, start.stepRowId, 'start_failed', () => this.runtime.start(start), null);
      // The conversation and the worktree are written while it is asked: the screens are told.
      if (!this.closed) this.changed(run, null);
    } finally {
      this.handing.delete(start.stepRowId);
    }
  }

  /** `delivering` is the question whose answer is on record as being handed over with this, or null. */
  private async handOver(run: RunRef, stepRowId: number, label: string, ask: () => Promise<void>, delivering: string | null): Promise<void> {
    let failure: string | null = null;
    const asking = ask();
    this.asks.set(stepRowId, asking);
    try {
      await asking;
    } catch (err) {
      failure = `${label}: ${messageOf(err)}`;
    } finally {
      if (this.asks.get(stepRowId) === asking) this.asks.delete(stepRowId);
    }
    if (this.closed) return;
    if (failure === null && delivering !== null && this.rows.get(stepRowId)) {
      await this.turn(run, () => {
        this.rows.markDelivered(stepRowId, delivering);
        return [];
      });
    }
    await this.afterHandover(run, stepRowId, failure);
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
        if (this.rows.get(stepRowId)?.state === 'running') this.rows.update(stepRowId, { reason: [hubPart(reason)] });
        return [];
      });
    } finally {
      cancelFailure = await this.cancel(stepRowId);
    }
    // Ended, stopped or gone while it was being cancelled.
    if (this.rows.get(stepRowId)?.state !== 'running') return;
    await this.turnAfter(run, async () => {
      const look = await this.lookAtTree(run, stepRowId);
      return () => {
        if (look === CALLED_OFF || this.rows.get(stepRowId)?.state !== 'running') return [];
        this.dropQuestion(run, stepRowId);
        const failed = cancelFailure === null ? null : `cancel_failed: ${cancelFailure}`;
        const changed = look?.report?.reason ?? null;
        const reasons = [changed, reason, failed].flatMap((said) => (said === null ? [] : [hubPart(said)]));
        this.rows.update(stepRowId, { state: 'confirm', reason: reasons, pushCheck: null, ...filesOfLook(look) });
        if (look) this.noteTree(run, stepRowId, changed);
        return this.advance(run);
      };
    });
  }

  /**
   * Calls the partner of a row off. Null when it is seen to have stopped; else why not, and the row keeps saying that
   * its partner may be at work.
   */
  private async cancel(stepRowId: number): Promise<string | null> {
    if (this.closed) return 'the hub is stopping';
    let why: string | null = null;
    try {
      await this.runtime.cancel(stepRowId);
      // What is still being asked may start something after this; it is called off again when that has been answered.
      if (this.asks.has(stepRowId)) why = 'it is still being asked to start';
    } catch (err) {
      console.warn(`[steps] step row ${stepRowId} could not be cancelled: ${messageOf(err)}`);
      why = messageOf(err);
    }
    if (!this.closed) this.setStopPending(stepRowId, why !== null);
    // Seen to have stopped: its idle process is ended too, and waited for, as the conversation is not known to be at rest
    // while its process is ending. A row still running or waiting keeps it.
    if (why === null) await this.releaseEnded([stepRowId]);
    return why;
  }

  private setStopPending(stepRowId: number, pending: boolean): void {
    // Gone with its task meanwhile: there is nothing left to say it on.
    const row = this.rows.get(stepRowId);
    if (row) writeStepsRun(this.db, this.store.refOf(row.runId), () => this.rows.setStopPending(stepRowId, pending));
  }
}
