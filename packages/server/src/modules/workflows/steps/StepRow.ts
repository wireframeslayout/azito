export type StepState = 'running' | 'confirm' | 'done' | 'failed' | 'cancelled';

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
  comment: string | null;
  causedBy: number | null;
  /** When the partner returned. Empty on a cancelled row whose partner has not been heard from. */
  endedAt: string | null;
}

export type StepAction =
  /** Ask the partners of a step. `causes` are the failed rows that sent the run back to it. */
  | { type: 'start'; stepId: string; attempt: number; profiles: string[]; causes: number[] }
  /** Record a step nothing can carry out, to wait for a person. */
  | { type: 'hold'; stepId: string; attempt: number; reason: string; causes: number[] }
  /** A failed row has no retry left: a person decides. */
  | { type: 'confirm'; rowId: number; reason: string }
  /** A successful partner of a failed step does not wait for an approval. */
  | { type: 'settle'; rowId: number }
  | { type: 'finish' };
