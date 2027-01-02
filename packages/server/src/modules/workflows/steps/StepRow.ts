import type { StepFiles } from '@azito/contract';
export type StepState = 'running' | 'confirm' | 'done' | 'failed' | 'cancelled';

/** `accepted_unchecked`: a person let the step be done although the hub did not find it so. */
export type PushCheckState = 'checking' | 'verified' | 'pr_not_checked' | 'accepted_unchecked';

/** One request of one step to one partner (`run_steps`). A step that has not started has no row. */
export interface StepRow {
  id: number;
  runId: number;
  stepId: string;
  /** From 1. */
  attempt: number;
  /** Which of the step's partners, from 0. */
  lane: number;
  state: StepState;
  profile: string | null;
  /** Why the row failed or waits for a person; stays after a person approved it. */
  reason: string | null;
  summary: string | null;
  /** The answer of an `evaluate` step's row. */
  choice: string | null;
  comment: string | null;
  causedBy: number | null;
  /** When the partner's result (done or failed) arrived. Empty on a row that left `running` without one: it may still come. */
  endedAt: string | null;
  /** The last question of this row that was answered: hearing of it again changes nothing. */
  answeredQuestionId: string | null;
  /** The held answer the row's last confirmation or question was answered with. */
  decisionAnswerId: string | null;
  /** Where the hub's check of a push step stands; null for a row it has not checked. */
  pushCheck: PushCheckState | null;
  /** The agent was told what its push step lacks; it is told once. */
  pushTold: boolean;
  /** Where the worktree was when a push step was handed over; null when that is not known. */
  pushBase: string | null;
  /** Null: nothing is known of the files, which does not say there are none. */
  files: StepFiles | null;
}

export type StepAction =
  /** Ask the partners of a step. `causes` are the failed rows that sent the run back to it. */
  | { type: 'start'; stepId: string; attempt: number; profiles: Array<string | null>; causes: number[] }
  /** Record a step nothing can carry out, to wait for a person. */
  | { type: 'hold'; stepId: string; attempt: number; reason: string; causes: number[] }
  /** A failed row has no retry left: a person decides. */
  | { type: 'confirm'; rowId: number; reason: string }
  /** A successful partner of a failed step does not wait for an approval. */
  | { type: 'settle'; rowId: number }
  | { type: 'finish' };
