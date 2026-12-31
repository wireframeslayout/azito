import type { SnapshotAgentStep, SnapshotEvaluateStep, SnapshotStep, SnapshotThreadsStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { parallelStepIds } from '../stepRules';
import { isWorkflowStepKind, type WorkflowStepKind } from '../stepKindRules';
import type { StepRow } from './StepRow';
import type { BatchStart, PartnerStart, PreviousResult, RetryCause, StepStart } from './StepRuntime';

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
export interface StepKind<S extends SnapshotStep = SnapshotStep, R extends PartnerStart = PartnerStart> {
  /** The profiles the step asks, one for each row; null for a row no profile is asked for. */
  partners(step: S): Array<string | null>;
  buildStart(input: StepStartInput<S>): R;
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

const agent: StepKind<SnapshotAgentStep, StepStart> = {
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

const evaluate: StepKind<SnapshotEvaluateStep, StepStart> = {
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

const threads: StepKind<SnapshotThreadsStep, BatchStart> = {
  partners: () => [null],
  buildStart: ({ snapshot, step, taskId, row }) => ({
    stepRowId: row.id, runId: row.runId, taskId, stepId: step.id, writes: true, target: snapshot.target, batch: snapshot.batch!,
  }),
};

/** Why a run with a `threads` step is not started yet, and what a row of one is held with where nothing carries it out. */
export const BATCH_NOT_AVAILABLE = 'batch_not_available';
/** What a step of a kind this build does not know is held with. */
export const UNKNOWN_STEP_KIND = 'unknown_step_kind';

const STEP_KINDS: Record<WorkflowStepKind, StepKind> = { agent, evaluate, threads };

/** The kind a step of a snapshot names; null for one this build does not know. */
export function kindNameOf(step: SnapshotStep): WorkflowStepKind | null {
  const name = step.kind ?? 'agent';
  return isWorkflowStepKind(name) ? name : null;
}

/** Null for a kind this build does not know. */
export function stepKindOf(step: SnapshotStep): StepKind | null {
  const name = kindNameOf(step);
  return name === null ? null : STEP_KINDS[name];
}

/** Whether the step is to change files. An evaluation never is. */
export function writesFiles(step: SnapshotStep): boolean {
  return step.kind !== 'evaluate' && step.writes;
}

/** How many rows a step asks for at once. A step of an unknown kind is held on one row. */
export function lanesOf(step: SnapshotStep): number {
  return stepKindOf(step)?.partners(step).length ?? 1;
}
