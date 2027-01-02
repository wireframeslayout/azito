import type { SqliteDatabase } from '../../../shared/db/Database';
import type { TreeState } from '../../git/readTreeState';
import type { RunRef } from '../../runs/Run';
import type { WorkflowStepKind } from '../stepKindRules';
import type { PushLack, PushVerdict } from './pushVerdict';
import { SqliteRunStepRepository } from './SqliteRunStepRepository';
import { SqliteStepsRunStore } from './SqliteStepsRunStore';
import { kindNameOf } from './stepKinds';
import type { ParentHeadTrail } from '../batch/parentHeadTrail';
import { SqliteRunItemRepository } from '../batch/SqliteRunItemRepository';
import { isBatchStart, type BatchStart, type PartnerStart, type RestoredStep, type StepRecoveryDecision, type StepRecoveryRow, type StepRuntime, type StepStart, type TreeReport, type PushAsked } from './StepRuntime';

type RowPartner = Pick<StepRuntime, 'answer' | 'cancel' | 'release' | 'letGoAtRest' | 'releaseAfterStep' | 'resume' | 'decideRecovery' | 'isBusy'>;

/** What carries out the rows of the kinds of step that are conversations. */
export interface StepPartner extends RowPartner {
  start(step: StepStart): Promise<void>;
}

/** What carries out the rows of a `threads` step. */
export interface BatchStepPartner extends RowPartner {
  record(start: BatchStart): void;
  start(start: BatchStart): Promise<void>;
}

export interface KindStepRuntimeDeps {
  db: SqliteDatabase;
  partners: Record<Exclude<WorkflowStepKind, 'threads'>, StepPartner> & { threads: BatchStepPartner };
  /**
   * The worktree is a run's matter, whatever the kinds of its steps. Only a conversation's step pushes, so what follows a
   * check of it goes to the same.
   */
  worktree: Pick<StepRuntime, 'treeChanges' | 'treeNow' | 'checkPush' | 'tellMissing'>;
  /** Where the steps of a run leave the parent's branch, which a batch after them asks. */
  trail: Pick<ParentHeadTrail, 'starting' | 'ending'>;
}

/** Gives each row to the partner of its step's kind, which is read from the run's snapshot. */
export class KindStepRuntime implements StepRuntime {
  private rows: SqliteRunStepRepository;
  private store: SqliteStepsRunStore;
  private items: SqliteRunItemRepository;
  /**
   * The kind of each step, by run. A run's snapshot is never rewritten, so reading and checking it once is enough; what
   * cannot be read is not kept and is looked at again.
   */
  private kinds = new Map<number, ReadonlyMap<string, WorkflowStepKind>>();

  constructor(private deps: KindStepRuntimeDeps) {
    this.rows = new SqliteRunStepRepository(deps.db);
    this.store = new SqliteStepsRunStore(deps.db);
    this.items = new SqliteRunItemRepository(deps.db);
  }

  record(start: BatchStart): void {
    this.deps.partners.threads.record(start);
  }

  async start(step: PartnerStart): Promise<void> {
    if (isBatchStart(step)) return this.deps.partners.threads.start(step);
    // A conversation's start is of its own kind; one that cannot be told apart is taken for an agent's (`ofUnknown`).
    const kind = this.kindOf({ taskId: step.taskId, runId: step.runId }, step.stepId);
    await this.deps.trail.starting(step);
    return this.deps.partners[kind === 'evaluate' ? 'evaluate' : 'agent'].start(step);
  }

  async ending(run: RunRef, stepRowId: number): Promise<void> {
    // A batch keeps its own account of the branch: what it took in, and where a person accepted it to be.
    if (this.items.list(stepRowId).length === 0) await this.deps.trail.ending(run, stepRowId);
  }

  async answer(stepRowId: number, questionId: string, answer: string): Promise<void> {
    return this.ofRow(stepRowId).answer(stepRowId, questionId, answer);
  }

  async cancel(stepRowId: number): Promise<void> {
    return this.ofRow(stepRowId).cancel(stepRowId);
  }

  async release(stepRowId: number): Promise<void> {
    return this.ofRow(stepRowId).release(stepRowId);
  }

  async letGoAtRest(stepRowId: number): Promise<boolean> {
    return this.ofRow(stepRowId).letGoAtRest(stepRowId);
  }

  async releaseAfterStep(stepRowId: number): Promise<void> {
    return this.ofRow(stepRowId).releaseAfterStep(stepRowId);
  }

  async resume(stepRowId: number, restored: RestoredStep): Promise<void> {
    return this.ofRow(stepRowId).resume(stepRowId, restored);
  }

  checkPush(run: RunRef, calledOff: AbortSignal, asked: PushAsked): Promise<PushVerdict> {
    return this.deps.worktree.checkPush(run, calledOff, asked);
  }

  async tellMissing(stepRowId: number, lacks: PushLack[]): Promise<void> {
    return this.deps.worktree.tellMissing(stepRowId, lacks);
  }

  decideRecovery(found: StepRecoveryRow): StepRecoveryDecision {
    return this.ofRow(found.row.id).decideRecovery(found);
  }

  isBusy(stepRowId: number): boolean {
    return this.ofRow(stepRowId).isBusy(stepRowId);
  }

  treeChanges(run: RunRef, stepRowId: number, calledOff: AbortSignal): Promise<TreeReport | null> {
    return this.deps.worktree.treeChanges(run, stepRowId, calledOff);
  }

  treeNow(run: RunRef, calledOff: AbortSignal): Promise<TreeState | null> {
    return this.deps.worktree.treeNow(run, calledOff);
  }

  private ofRow(stepRowId: number): RowPartner {
    const row = this.rows.get(stepRowId);
    if (!row) return this.ofUnknown();
    // Also where the snapshot cannot be read any more: what holds sub-threads is stopped as a batch.
    if (this.items.list(stepRowId).length > 0) return this.deps.partners.threads;
    const kind = this.kindOf(this.store.refOf(row.runId), row.stepId);
    return kind === undefined ? this.ofUnknown() : this.deps.partners[kind];
  }

  private kindOf(run: RunRef, stepId: string): WorkflowStepKind | undefined {
    return (this.kinds.get(run.runId) ?? this.readKinds(run))?.get(stepId);
  }

  private readKinds(run: RunRef): ReadonlyMap<string, WorkflowStepKind> | undefined {
    const snapshot = this.store.snapshot(run);
    if (!snapshot) return undefined;
    const kinds = new Map(snapshot.steps.flatMap((step) => {
      const kind = kindNameOf(step);
      return kind === null ? [] : [[step.id, kind] as const];
    }));
    this.kinds.set(run.runId, kinds);
    return kinds;
  }

  /**
   * For a row whose kind cannot be told (it is gone, its snapshot cannot be read, or this build does not know the kind):
   * it is taken to be a conversation's, so that it can still be stopped and cleaned up after.
   */
  private ofUnknown(): RowPartner {
    return this.deps.partners.agent;
  }
}
