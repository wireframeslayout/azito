import type { WorkflowConversation, WorkflowVerifyKind } from '../Workflow';
import type { RunTarget, SnapshotProfile, SnapshotSkill } from '../snapshot/RunSnapshotContent';

/** What one partner of an earlier step returned. */
export interface PreviousResult {
  stepId: string;
  lane: number;
  profile: string | null;
  summary: string | null;
  /** Set when a person let the run go on although this partner did not succeed. */
  approvedDespite: string | null;
}

/** A failure that sent the run back to this step. */
export interface RetryCause {
  stepId: string;
  lane: number;
  reason: string | null;
}

/** Everything a partner is given. All of it comes from the run's snapshot and rows; nothing is looked up later. */
export interface StepStart {
  stepRowId: number;
  runId: number;
  taskId: number;
  stepId: string;
  label: string;
  attempt: number;
  lane: number;
  skill: SnapshotSkill & { name: string };
  modules: Record<string, string>;
  profile: SnapshotProfile & { name: string };
  target: RunTarget;
  conversation: WorkflowConversation;
  writes: boolean;
  verify: WorkflowVerifyKind | null;
  /** What a person wrote when sending the step back. */
  comment: string | null;
  previous: PreviousResult[];
  retry: RetryCause[];
}

/** Who carries the steps out. */
export interface StepRuntime {
  /**
   * Called once, after the request is recorded. Resolving means "handed over"; the end arrives at `StepRunner.onEnd`.
   * The message of a rejection is recorded: it must not hold secrets (such as a profile's extra arguments).
   */
  start(step: StepStart): Promise<void>;
  /** A rejection's message is recorded, under the same rule as `start`. */
  answer(stepRowId: number, questionId: string, answer: string): Promise<void>;
  /**
   * May be called more than once for a row, also for one that was never started or is gone. It has to settle within a
   * bounded time: nothing goes on until it does. An end that comes of the cancel is `no_report` or `error`, never `failed`,
   * which would send the run back. A rejection's message may be recorded, under the same rule as `start`.
   */
  cancel(stepRowId: number): Promise<void>;
}

/** Starts the `questionId` of a permission request: it is answered in its conversation, never through the run. */
export const REQUEST_QUESTION_PREFIX = 'request:';

export type StepEnd =
  | { outcome: 'done' | 'failed'; summary: string | null; reason: string | null }
  /** `questionId` tells one question of a row from the next; hearing of the same one again keeps it. */
  | { outcome: 'question'; questionId: string; question: string }
  | { outcome: 'no_report' | 'error'; reason: string };
