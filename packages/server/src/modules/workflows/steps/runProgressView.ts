import type { StepFiles, WorkflowRunProgress } from '@azito/contract';
import { reasonPartsOf } from './reasonParts';
import type { SnapshotStep } from '../snapshot/RunSnapshotContent';
import { laneName } from './laneName';
import type { WaitingStepRow } from './SqliteRunStepRepository';
import type { StepQuestion } from './SqliteStepsRunStore';
import { SHOWN_FILES } from './stepFiles';
import { lanesOf } from './stepKinds';
import { REQUEST_QUESTION_PREFIX } from './StepRuntime';
import { stepProgress, type StepProgress } from './stepStatus';

type StepView = WorkflowRunProgress['steps'][number];

/** The item of the list of actions a step waits with: a question of its conversation, or a confirmation of its rows. */
function waitingItemOf(rows: readonly WaitingStepRow[], questions: readonly StepQuestion[]): StepView['waitingItem'] {
  const question = questions.find(({ stepRowId }) => rows.some((row) => row.id === stepRowId && row.state === 'running'));
  if (question) {
    return question.questionId.startsWith(REQUEST_QUESTION_PREFIX)
      ? { source: 'session_request', id: question.questionId.slice(REQUEST_QUESTION_PREFIX.length) }
      : { source: 'run_step', id: String(question.stepRowId) };
  }
  // By row ID, the first of which names the item (`WaitingSteps`). A partner still at work holds the confirmation back.
  if (rows.some((row) => row.state === 'running')) return null;
  const confirm = rows.filter((row) => row.state === 'confirm').map((row) => row.id);
  return confirm.length > 0 ? { source: 'run_step', id: String(Math.min(...confirm)) } : null;
}

function statusOf({ status, rows }: StepProgress, waiting: boolean, active: boolean): StepView['status'] {
  if (waiting) return 'confirm';
  if (!active && rows.some((row) => row.state === 'cancelled')) return 'stopped';
  switch (status) {
    case 'running': return 'running';
    case 'complete': return 'done';
    case 'skipped': return 'skipped';
    case 'failed':
    case 'exhausted': return 'failed';
    case 'waiting': return 'confirm';
    default: return active ? 'pending' : 'not_run';
  }
}

/** All that changed is read where it is approved; the run's own screen shows the first. */
const shownInProgress = (files: StepFiles | null): StepFiles | null => (files?.changed
  ? { ...files, changed: { ...files.changed, names: files.changed.names.slice(0, SHOWN_FILES) } }
  : files);

/** Where each step of a run stands, in the order of the definition, as a screen shows it. No side effects. */
export function runProgressView(
  steps: readonly SnapshotStep[], rows: readonly WaitingStepRow[], questions: readonly StepQuestion[], active: boolean,
): StepView[] {
  return [...stepProgress(steps, rows).values()].map((progress) => {
    const { step, attempt } = progress;
    // `stepProgress` keeps the rows it was given.
    const own = progress.rows as WaitingStepRow[];
    const waitingItem = active ? waitingItemOf(own, questions) : null;
    return {
      id: step.id,
      label: step.label,
      kind: step.kind ?? 'agent',
      after: step.after,
      when: step.when,
      ...(step.kind === 'evaluate' && { question: step.question }),
      status: statusOf(progress, waitingItem !== null, active),
      attempt,
      waitingItem,
      partners: own.map((row) => ({
        rowId: row.id,
        name: laneName({ stepId: step.id, lane: row.lane, lanes: lanesOf(step), profile: row.profile }),
        state: row.state,
        reason: row.reason,
        reasonParts: reasonPartsOf(row.reason, row.reasonParts),
        summary: row.summary,
        choice: row.choice,
        pushCheck: row.pushCheck,
        files: shownInProgress(row.files),
        sessionId: row.sessionId,
        sessionNumber: row.sessionNumber,
      })),
    };
  });
}
