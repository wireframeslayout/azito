import type { RunRef } from '../../../runs/Run';
import type { WorkflowRunSnapshot } from '../../snapshot/RunSnapshotContent';
import { recordedRequest, startOfRow } from '../applyDecision';
import type { StepQuestion } from '../SqliteStepsRunStore';
import type { StepRow } from '../StepRow';
import type { RestoredStep, StepRecoveryDecision, StepRecoveryRow, PartnerStart } from '../StepRuntime';

export interface RecoveryInput {
  run: RunRef;
  rows: StepRow[];
  /** The run goes on: of one that does not, only called-off rows are looked at. */
  active: boolean;
  snapshot: WorkflowRunSnapshot | null;
  questions: readonly StepQuestion[];
  decide(found: StepRecoveryRow): StepRecoveryDecision;
  /** Something is being asked about the row now. */
  isHanding(rowId: number): boolean;
  /** Rows whose partner is not known to have stopped. */
  stopPending: readonly number[];
}

export interface RecoveryPlan {
  restarts: PartnerStart[];
  resumes: Array<{ rowId: number; restored: RestoredStep }>;
  giveUps: Array<{ rowId: number; reason: string }>;
  stops: number[];
  /** Rows whose partner has reported and whose push was being checked: the hub checks them again by itself. */
  checks: number[];
}

/** What a restart of the hub leaves to be done for one run. Writes nothing. */
export function planRecovery({ run, rows, active, snapshot, questions, decide, isHanding, stopPending }: RecoveryInput): RecoveryPlan {
  const plan: RecoveryPlan = { restarts: [], resumes: [], giveUps: [], stops: [], checks: [] };
  for (const row of rows) {
    if (isHanding(row.id)) continue;
    // A stop that was not seen through is asked again, whatever has become of the row; a running one has its own say below.
    if (stopPending.includes(row.id) && row.state !== 'running') {
      plan.stops.push(row.id);
      continue;
    }
    if (row.state !== 'cancelled' && !(active && row.state === 'running')) continue;
    if (row.state === 'running' && row.pushCheck === 'checking') {
      plan.checks.push(row.id);
      continue;
    }
    const questionId = questions.find((question) => question.stepRowId === row.id)?.questionId ?? null;
    const decision = decide({ row, questionId, snapshotTrusted: snapshot !== null });
    switch (decision.type) {
      case 'restart':
        plan.restarts.push(startOfRow(snapshot!, run, rows, row, recordedRequest(row)));
        break;
      case 'resume':
        plan.resumes.push({ rowId: row.id, restored: decision.restored });
        break;
      case 'give_up':
        plan.giveUps.push({ rowId: row.id, reason: decision.reason });
        break;
      case 'stop':
        plan.stops.push(row.id);
        break;
      case 'none':
        break;
    }
  }
  return plan;
}
