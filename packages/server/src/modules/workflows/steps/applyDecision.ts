import type { RunRef } from '../../runs/Run';
import type { SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import type { NewStepRow, SqliteRunStepRepository } from './SqliteRunStepRepository';
import { stepKindOf } from './stepKinds';
import { stepProgress } from './stepStatus';
import type { StepAction, StepRow } from './StepRow';
import type { PreviousResult, StepStart } from './StepRuntime';

/** What a person wrote when sending a step back, for the attempt that follows. */
export interface SendBack {
  stepId: string;
  comment: string;
}

export interface AppliedDecision {
  /** Recorded as running; to be asked once, after the transaction. */
  starts: StepStart[];
  finished: boolean;
}

type AskAction = Extract<StepAction, { type: 'start' | 'hold' }>;

/** `caused_by` names one row only; the comment keeps the other failures the run went back for. */
function commentFor(action: AskAction, sendBack: SendBack | undefined): string | null {
  if (sendBack?.stepId === action.stepId) return sendBack.comment;
  return action.causes.length > 1 ? `also_caused_by: ${action.causes.slice(1).join(',')}` : null;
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

function previousOf(step: SnapshotStep, rows: StepRow[], steps: readonly SnapshotStep[]): PreviousResult[] {
  const progress = stepProgress(steps, rows);
  return step.after.flatMap((id) => progress.get(id)!.rows.map((row) => ({
    stepId: row.stepId,
    lane: row.lane,
    profile: row.profile,
    summary: row.summary,
    approvedDespite: row.reason,
  })));
}

function startsFor(
  repository: SqliteRunStepRepository,
  run: RunRef,
  snapshot: WorkflowRunSnapshot,
  asked: Array<{ action: AskAction; rowIds: number[] }>,
  sendBack: SendBack | undefined,
): StepStart[] {
  const rows = repository.list(run.runId);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return asked.flatMap(({ action, rowIds }) => {
    if (action.type !== 'start') return [];
    const step = snapshot.steps.find((s) => s.id === action.stepId)!;
    const previous = previousOf(step, rows, snapshot.steps);
    const retry = action.causes.map((id) => {
      const cause = byId.get(id)!;
      return { stepId: cause.stepId, lane: cause.lane, reason: cause.reason };
    });
    const comment = sendBack?.stepId === step.id ? sendBack.comment : null;
    return rowIds.map((rowId) => stepKindOf(step)!.buildStart({
      snapshot, step, taskId: run.taskId, row: byId.get(rowId)!, comment, previous, retry,
    }));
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
        repository.update(action.rowId, { state: 'confirm', reason: action.reason });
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
