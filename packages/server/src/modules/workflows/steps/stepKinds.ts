import type { SnapshotAgentStep, SnapshotEvaluateStep, SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { parallelStepIds } from '../stepRules';
import { isWorkflowStepKind, type WorkflowStepKind } from '../stepKindRules';
import type { StepRow } from './StepRow';
import type { PreviousResult, RetryCause, StepStart } from './StepRuntime';

export interface StepStartInput<S extends SnapshotStep = SnapshotStep> {
  snapshot: WorkflowRunSnapshot;
  step: S;
  taskId: number;
  /** The row just recorded for this request. */
  row: Pick<StepRow, 'id' | 'runId' | 'attempt' | 'lane' | 'profile'>;
  comment: string | null;
  previous: PreviousResult[];
  retry: RetryCause[];
}

/** What a kind of step does. A new kind is one entry in the table below. */
export interface StepKind<S extends SnapshotStep = SnapshotStep> {
  /** The profiles the step asks, one for each partner. */
  partners(step: S): string[];
  buildStart(input: StepStartInput<S>): StepStart;
}

/** What every kind gives its partner in the same way. */
function commonStart({ snapshot, step, taskId, row, comment, previous, retry }: StepStartInput) {
  const profileName = row.profile!;
  return {
    stepRowId: row.id,
    runId: row.runId,
    taskId,
    stepId: step.id,
    label: step.label,
    attempt: row.attempt,
    lane: row.lane,
    parallel: parallelStepIds(snapshot.steps).has(step.id),
    modules: snapshot.modules,
    profile: { name: profileName, ...snapshot.profiles[profileName] },
    target: snapshot.target,
    comment,
    previous,
    retry,
  };
}

const agent: StepKind<SnapshotAgentStep> = {
  partners: (step) => step.profiles,
  buildStart(input) {
    const { snapshot, step } = input;
    return {
      ...commonStart(input),
      lanes: step.profiles.length,
      skill: { name: step.skill, ...snapshot.skills[step.skill] },
      conversation: step.conversation,
      writes: step.writes,
      verify: step.verify ?? null,
      choices: null,
    };
  },
};

/** The hub's own words around the question: an evaluation has no skill of the packages. */
const evaluationBody = (question: string): string => [
  '## Evaluation',
  '',
  'Decide the question below. Do not carry out the work it is about: only choose an answer.',
  '',
  question,
].join('\n');

const evaluate: StepKind<SnapshotEvaluateStep> = {
  partners: (step) => step.profiles,
  buildStart(input) {
    const { step } = input;
    return {
      ...commonStart(input),
      lanes: 1,
      skill: { name: 'evaluate', layer: 'builtin', body: evaluationBody(step.question), files: [] },
      conversation: 'new',
      writes: false,
      verify: null,
      choices: step.choices,
    };
  },
};

/** A kind this build reads and shows, and cannot carry out yet. */
interface UnavailableStepKind {
  unavailable: string;
}

/** Why a run with a `threads` step is not started, and what a row of one is held with. */
export const BATCH_NOT_AVAILABLE = 'batch_not_available';

const STEP_KINDS: Record<WorkflowStepKind, StepKind | UnavailableStepKind> = {
  agent, evaluate, threads: { unavailable: BATCH_NOT_AVAILABLE },
};

/** The kind a step of a snapshot names; null for one this build does not know. */
export function kindNameOf(step: SnapshotStep): WorkflowStepKind | null {
  const name = step.kind ?? 'agent';
  return isWorkflowStepKind(name) ? name : null;
}

/** Null for a kind this build cannot carry out. */
export function stepKindOf(step: SnapshotStep): StepKind | null {
  const name = kindNameOf(step);
  const kind = name === null ? null : STEP_KINDS[name];
  return kind === null || 'unavailable' in kind ? null : kind;
}

/** Why the step cannot be carried out: what a step `stepKindOf` answers null for is held with. */
export function unavailableReason(step: SnapshotStep): string {
  const name = kindNameOf(step);
  const kind = name === null ? null : STEP_KINDS[name];
  return kind !== null && 'unavailable' in kind ? kind.unavailable : 'unknown_step_kind';
}

/** Whether the step is to change files. An evaluation never is. */
export function writesFiles(step: SnapshotStep): boolean {
  return step.kind !== 'evaluate' && step.writes;
}

/** How many partners a step asks. A step of a kind nothing can carry out is held on one row. */
export function lanesOf(step: SnapshotStep): number {
  return stepKindOf(step)?.partners(step).length ?? 1;
}
