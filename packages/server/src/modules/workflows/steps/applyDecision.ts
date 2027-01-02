import { prefixed } from './reasonParts';
import { readPrOtherBase } from '@azito/shared';
import type { RunRef } from '../../runs/Run';
import type { SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import type { NewStepRow, SqliteRunStepRepository } from './SqliteRunStepRepository';
import { lanesOf, stepKindOf } from './stepKinds';
import { stepProgress } from './stepStatus';
import type { StepAction, StepRow } from './StepRow';
import type { PartnerStart, PreviousResult } from './StepRuntime';

/** What a person wrote when sending a step back, for the attempt that follows. */
export interface SendBack {
  stepId: string;
  comment: string;
}

export interface AppliedDecision {
  /** Recorded as running; to be asked once, after the transaction. */
  starts: PartnerStart[];
  finished: boolean;
}

type AskAction = Extract<StepAction, { type: 'start' | 'hold' }>;

/** `caused_by` names one row only; the comment keeps the other failures the run went back for. */
function commentFor(action: AskAction, sendBack: SendBack | undefined): string | null {
  if (sendBack?.stepId === action.stepId) return sendBack.comment;
  return action.causes.length > 1 ? `${ALSO_CAUSED_BY}${action.causes.slice(1).join(',')}` : null;
}

function rowsFor(run: RunRef, action: AskAction, sendBack: SendBack | undefined): NewStepRow[] {
  const shared = {
    runId: run.runId,
    stepId: action.stepId,
    attempt: action.attempt,
    comment: commentFor(action, sendBack),
    causedBy: action.causes[0] ?? null,
  };
  if (action.type === 'hold') return [{ ...shared, lane: 0, state: 'confirm', profile: null, reason: action.reason }];
  return action.profiles.map((profile, lane) => ({ ...shared, lane, state: 'running', profile, reason: null }));
}

const ALSO_CAUSED_BY = 'also_caused_by: ';

/** What a row was asked with, read back from how `rowsFor` wrote it. */
export function recordedRequest(row: StepRow): { comment: string | null; causes: number[] } {
  if (row.causedBy === null) return { comment: row.comment, causes: [] };
  const others = row.comment?.startsWith(ALSO_CAUSED_BY) ? row.comment.slice(ALSO_CAUSED_BY.length).split(',').map(Number) : [];
  return { comment: null, causes: [row.causedBy, ...others] };
}

function previousOf(step: SnapshotStep, rows: StepRow[], steps: readonly SnapshotStep[]): PreviousResult[] {
  const progress = stepProgress(steps, rows);
  return step.after.flatMap((id) => {
    const { step: earlier, rows: partners } = progress.get(id)!;
    return partners.map((row) => ({
      stepId: row.stepId,
      lane: row.lane,
      lanes: lanesOf(earlier),
      profile: row.profile,
      summary: row.summary,
      // A remark of the hub's on a push that went through is not a failure a person let pass.
      approvedDespite: row.reason !== null && readPrOtherBase(row.reason) ? null : row.reason,
      choice: row.choice,
    }));
  });
}

/** What the partner of a recorded row is given. `rows` are all the run's. */
export function startOfRow(
  snapshot: WorkflowRunSnapshot,
  run: RunRef,
  rows: StepRow[],
  row: StepRow,
  { comment, causes }: { comment: string | null; causes: number[] },
): PartnerStart {
  const step = snapshot.steps.find((s) => s.id === row.stepId)!;
  const retry = causes.map((id) => {
    const cause = rows.find((other) => other.id === id)!;
    const lanes = lanesOf(snapshot.steps.find((s) => s.id === cause.stepId)!);
    return { stepId: cause.stepId, lane: cause.lane, lanes, profile: cause.profile, reason: cause.reason };
  });
  return stepKindOf(step)!.buildStart({
    snapshot, step, taskId: run.taskId, row, comment, previous: previousOf(step, rows, snapshot.steps), retry,
  });
}

function startsFor(
  repository: SqliteRunStepRepository,
  run: RunRef,
  snapshot: WorkflowRunSnapshot,
  asked: Array<{ action: AskAction; rowIds: number[] }>,
  sendBack: SendBack | undefined,
): PartnerStart[] {
  const rows = repository.list(run.runId);
  return asked.flatMap(({ action, rowIds }) => {
    if (action.type !== 'start') return [];
    const comment = sendBack?.stepId === action.stepId ? sendBack.comment : null;
    return rowIds.map((rowId) => startOfRow(snapshot, run, rows, rows.find((row) => row.id === rowId)!, { comment, causes: action.causes }));
  });
}

/** Writes what `decideNext` decided. Called inside the run's transaction. */
export function applyDecision(
  repository: SqliteRunStepRepository,
  run: RunRef,
  snapshot: WorkflowRunSnapshot,
  actions: readonly StepAction[],
  sendBack: SendBack | undefined,
): AppliedDecision {
  const asked: Array<{ action: AskAction; rowIds: number[] }> = [];
  let finished = false;
  for (const action of actions) {
    switch (action.type) {
      case 'start':
      case 'hold':
        asked.push({ action, rowIds: rowsFor(run, action, sendBack).map((row) => repository.insert(row)) });
        break;
      case 'confirm':
        repository.update(action.rowId, { state: 'confirm', reason: prefixed('max_retries', repository.reasonParts(action.rowId)) });
        break;
      case 'settle':
        repository.update(action.rowId, { state: 'done' });
        break;
      case 'finish':
        finished = true;
        break;
    }
  }
  return { starts: startsFor(repository, run, snapshot, asked, sendBack), finished };
}
