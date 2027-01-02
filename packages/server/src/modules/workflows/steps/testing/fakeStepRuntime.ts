import type { TreeState } from '../../../git/readTreeState';
import type { RunRef } from '../../../runs/Run';
import type { PushLack, PushVerdict } from '../pushVerdict';
import { decideStepRecovery } from '../recovery/decideStepRecovery';
import type { RestoredStep, StepRecoveryDecision, StepRecoveryFacts, StepRecoveryRow, BatchStart, PartnerStart, StepRuntime, StepStart, TreeReport, PushAsked } from '../StepRuntime';

/** A partner that only writes down what it is asked. `failStart` / `failAnswer` / `failCancel` make it refuse. */
export class FakeStepRuntime implements StepRuntime {
  readonly starts: StepStart[] = [];
  readonly answers: Array<[number, string, string]> = [];
  readonly cancels: number[] = [];
  readonly released: number[] = [];
  readonly releasedAfterStep: number[] = [];
  readonly resumes: Array<[number, RestoredStep]> = [];
  /** What is known of a row's conversation; a row not named here was never given one. */
  readonly facts = new Map<number, Partial<StepRecoveryFacts>>();
  failResume: Error | null = null;
  failStart: (start: StepStart) => Error | null = () => null;
  failAnswer: Error | null = null;
  failCancel: Error | null = null;
  onStart: (start: StepStart) => Promise<void> = async () => undefined;
  onAnswer: () => Promise<void> = async () => undefined;
  onCancel: (stepRowId: number) => Promise<void> = async () => undefined;
  onRelease: (stepRowId: number) => Promise<void> = async () => undefined;
  /** The rows the worktree was compared for. */
  readonly compared: number[] = [];
  changes: (stepRowId: number) => Promise<TreeReport | null> = async () => null;
  now: TreeState | null = null;

  /** The runs whose push was checked. */
  readonly pushChecks: number[] = [];
  readonly told: Array<[number, PushLack[]]> = [];
  push: (calledOff: AbortSignal) => Promise<PushVerdict> = async () => ({ type: 'verified', prUrl: null });
  /** What the real runtime writes with the message it hands over. */
  onTell: (stepRowId: number) => Promise<void> = async () => undefined;

  readonly pushAsked: PushAsked[] = [];

  async checkPush(run: RunRef, calledOff: AbortSignal, asked: PushAsked): Promise<PushVerdict> {
    this.pushAsked.push(asked);
    this.pushChecks.push(run.runId);
    return this.push(calledOff);
  }

  async tellMissing(stepRowId: number, lacks: PushLack[]): Promise<void> {
    this.told.push([stepRowId, lacks]);
    await this.onTell(stepRowId);
  }

  record(_start: BatchStart): void {}

  async ending(_run: RunRef, _stepRowId: number): Promise<void> {}

  async start(partnerStart: PartnerStart): Promise<void> {
    // The batch's own rows are not among what these tests ask of conversations.
    const step = partnerStart as StepStart;
    this.starts.push(step);
    await this.onStart(step);
    const failure = this.failStart(step);
    if (failure) throw failure;
  }

  async answer(stepRowId: number, questionId: string, answer: string): Promise<void> {
    await this.onAnswer();
    if (this.failAnswer) throw this.failAnswer;
    this.answers.push([stepRowId, questionId, answer]);
  }

  async release(stepRowId: number): Promise<void> {
    this.released.push(stepRowId);
    await this.onRelease(stepRowId);
  }

  async letGoAtRest(): Promise<boolean> {
    return true;
  }

  async releaseAfterStep(stepRowId: number): Promise<void> {
    this.releasedAfterStep.push(stepRowId);
    await this.onRelease(stepRowId);
  }

  async cancel(stepRowId: number): Promise<void> {
    this.cancels.push(stepRowId);
    await this.onCancel(stepRowId);
    if (this.failCancel) throw this.failCancel;
  }

  async treeNow(): Promise<TreeState | null> {
    return this.now;
  }

  async treeChanges(_run: RunRef, stepRowId: number, _calledOff: AbortSignal): Promise<TreeReport | null> {
    this.compared.push(stepRowId);
    return this.changes(stepRowId);
  }

  decideRecovery(found: StepRecoveryRow): StepRecoveryDecision {
    return decideStepRecovery({ ...found, facts: this.inspect(found.row.id) });
  }

  isBusy(stepRowId: number): boolean {
    return this.inspect(stepRowId).busy;
  }

  inspect(stepRowId: number): StepRecoveryFacts {
    return {
      sessionId: null, commandId: null, hasText: false, recorded: false, toldQuestionId: null, reportQuestionId: null,
      answer: null, absence: null, busy: false, ...this.facts.get(stepRowId),
    };
  }

  async resume(stepRowId: number, restored: RestoredStep): Promise<void> {
    this.resumes.push([stepRowId, restored]);
    if (this.failResume) throw this.failResume;
  }

  /** `step#attempt.lane` of every request, in order. */
  asked(): string[] {
    return this.starts.map((s) => `${s.stepId}#${s.attempt}.${s.lane}`);
  }
}
