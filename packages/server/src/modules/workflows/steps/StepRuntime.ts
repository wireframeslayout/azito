import type { StepFiles } from '@azito/contract';
import type { TreeState } from '../../git/readTreeState';
import type { RunRef } from '../../runs/Run';
import type { WorkflowConversation, WorkflowVerifyKind } from '../Workflow';
import type { RunTarget, SnapshotBatch, SnapshotProfile, SnapshotSkill } from '../snapshot/RunSnapshotContent';
import type { PushLack, PushVerdict } from './pushVerdict';
import type { StepRow } from './StepRow';

/** What one partner of an earlier step returned. */
export interface PreviousResult {
  stepId: string;
  lane: number;
  /** How many partners that step asks. */
  lanes: number;
  profile: string | null;
  summary: string | null;
  /** Set when a person let the run go on although this partner did not succeed. */
  approvedDespite: string | null;
  /** The answer of an evaluation; null for any other step. */
  choice: string | null;
}

/** A failure that sent the run back to this step. */
export interface RetryCause {
  stepId: string;
  lane: number;
  lanes: number;
  profile: string | null;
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
  lanes: number;
  /** Another step in the snapshot can run alongside this one against the same folder. */
  parallel: boolean;
  /** The run has a batch of sub-threads. */
  ofBatch: boolean;
  skill: SnapshotSkill & { name: string };
  modules: Record<string, string>;
  profile: SnapshotProfile & { name: string };
  target: RunTarget;
  conversation: WorkflowConversation;
  writes: boolean;
  verify: WorkflowVerifyKind | null;
  /** The answers an evaluation chooses from; null for any other step. */
  choices: string[] | null;
  /** What a person wrote when sending the step back. */
  comment: string | null;
  previous: PreviousResult[];
  retry: RetryCause[];
}

/** What the row of a `threads` step is given: it has no partner of its own, only the sub-threads to carry out. */
export interface BatchStart {
  stepRowId: number;
  runId: number;
  taskId: number;
  stepId: string;
  writes: true;
  target: RunTarget;
  batch: SnapshotBatch;
}

export type PartnerStart = StepStart | BatchStart;

export function isBatchStart(start: PartnerStart): start is BatchStart {
  return 'batch' in start;
}

/** What is written down about a row beyond the row itself, and where its conversation stands. */
export interface StepRecoveryFacts {
  sessionId: number | null;
  /** The message being waited on. */
  commandId: string | null;
  /** The message is kept, to be sent. */
  hasText: boolean;
  /** The conversation has written the message down. */
  recorded: boolean;
  toldQuestionId: string | null;
  reportQuestionId: string | null;
  /** The answer being handed over. */
  answer: string | null;
  /** Why the conversation cannot be gone on with at all, or null. */
  absence: 'gone' | 'archived' | 'in_terminal' | null;
  /** A step's message is the latest of the conversation, and something of it may still be at work. */
  busy: boolean;
}

/** What the watch of a row knew before the hub stopped. */
export interface RestoredStep {
  /** The message whose question the run holds already. */
  told: string | null;
  /** The permission request the run was told of. */
  requestId: number | null;
  answer: { questionId: string; text: string } | null;
}

/** A row as a restart of the hub finds it. */
export interface StepRecoveryRow {
  row: StepRow;
  /** The question of this row the run was told of, or null. */
  questionId: string | null;
  snapshotTrusted: boolean;
}

export type StepRecoveryDecision =
  | { type: 'none' }
  /** The row is called off, and its partner may still be at work. */
  | { type: 'stop' }
  | { type: 'give_up'; reason: string }
  /** Nothing was handed to a partner: the row is asked again from the start. */
  | { type: 'restart' }
  /** The row goes on with its partner; `send` says its message still has to reach it. */
  | { type: 'resume'; send: boolean; restored: RestoredStep };

/** Who carries the steps out. */
export interface StepRuntime {
  /** Writes what goes with the row of a `threads` step, in the transaction that records the row. */
  record(start: BatchStart): void;
  /**
   * Called once, after the request is recorded. Resolving means "handed over"; the end arrives at `StepRunner.onEnd`.
   * The message of a rejection is recorded: it must not hold secrets (such as a profile's extra arguments).
   */
  start(step: PartnerStart): Promise<void>;
  /** Told before the end of a running row is written down. Does not reject. */
  ending(run: RunRef, stepRowId: number): Promise<void>;
  /** A rejection's message is recorded, under the same rule as `start`. */
  answer(stepRowId: number, questionId: string, answer: string): Promise<void>;
  /**
   * May be called more than once for a row, also for one that was never started or is gone. It has to settle within a
   * bounded time: nothing goes on until it does. An end that comes of the cancel is `no_report` or `error`, never `failed`,
   * which would send the run back. A rejection's message may be recorded, under the same rule as `start`.
   */
  cancel(stepRowId: number): Promise<void>;
  /** Ends what the row's partner keeps running while it does nothing, so that the worktree can be removed. */
  release(stepRowId: number): Promise<void>;
  /** Ends the partner's idle process. False, and nothing is ended, when it is not at rest. */
  letGoAtRest(stepRowId: number): Promise<boolean>;
  /** Ends a completed row's idle partner only when no conversation work must stay attached. */
  releaseAfterStep(stepRowId: number): Promise<void>;
  /** What a restart of the hub does about a row. Writes nothing. */
  decideRecovery(found: StepRecoveryRow): StepRecoveryDecision;
  /** Whether the row's partner is still at its work. */
  isBusy(stepRowId: number): boolean;
  /**
   * What became of the worktree since the read-only steps that end with this row began; null when nothing did. Does not
   * reject: a worktree that cannot be compared is said so. `calledOff` ends the reading.
   */
  treeChanges(run: RunRef, stepRowId: number, calledOff: AbortSignal): Promise<TreeReport | null>;
  /** The worktree of the run's read-only steps as it is now; null when it cannot be read. Does not reject. */
  treeNow(run: RunRef, calledOff: AbortSignal): Promise<TreeState | null>;
  /** Whether the push step of a running row is done, opening its PR where that is the hub's to do. Does not reject. */
  checkPush(run: RunRef, calledOff: AbortSignal, asked: PushAsked): Promise<PushVerdict>;
  /** Tells the row's conversation what its push still lacks; the row is no longer being checked once that is written. */
  tellMissing(stepRowId: number, lacks: PushLack[]): Promise<void>;
  /**
   * Takes a row up after a restart of the hub: hands over its answer, or sends its message if the conversation does not
   * have it, and watches it. A rejection's message is recorded, under the same rule as `start`.
   */
  resume(stepRowId: number, restored: RestoredStep): Promise<void>;
}

/** What the row of the step says of it. */
export interface PushAsked {
  /** The agent has been told once what was missing. */
  told: boolean;
  /** Where the worktree was when the step began; null when that is not known. */
  since: string | null;
}

/** What became of the worktree during read-only steps. */
export interface TreeReport {
  /** Why a person has to look; null: nothing to stop for. */
  reason: string | null;
  files: StepFiles;
  /** Every untracked path behind `files.changed`; null when there are too many to be kept, or none. */
  untracked: string[] | null;
}

/** Starts the `questionId` of a permission request: it is answered in its conversation, never through the run. */
export const REQUEST_QUESTION_PREFIX = 'request:';

export type StepEnd =
  /** `choice` is the answer of an evaluation; null for any other step. */
  | { outcome: 'done'; summary: string | null; reason: string | null; choice: string | null }
  | { outcome: 'failed'; summary: string | null; reason: string | null }
  /** `questionId` tells one question of a row from the next; hearing of the same one again keeps it. */
  | { outcome: 'question'; questionId: string; question: string }
  /**
   * `reason`: the hub's words, which follow the word for the outcome. `agentText`: what an agent, or the program it runs
   * in, wrote, which follows them.
   */
  | { outcome: 'no_report' | 'error'; reason: string | null; agentText?: string };
