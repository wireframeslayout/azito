import type { SnapshotAgentStep, SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { parallelStepIds } from '../stepRules';
import { isWorkflowStepKind, type WorkflowStepKind } from '../stepKindRules';
import type { StepRow } from './StepRow';
import type { PreviousResult, RetryCause, StepStart } from './StepRuntime';

export interface StepStartInput {
  snapshot: WorkflowRunSnapshot;
  step: SnapshotStep;
  taskId: number;
  /** The row just recorded for this request. */
  row: StepRow;
  comment: string | null;
  previous: PreviousResult[];
  retry: RetryCause[];
}

/** What a kind of step does. A new kind is one entry in the table below. */
export interface StepKind {
  buildStart(input: StepStartInput): StepStart;
}

const agent: StepKind = {
  buildStart({ snapshot, step, taskId, row, comment, previous, retry }) {
    const profileName = row.profile!;
    const agentStep = step as SnapshotAgentStep;
    if (agentStep.skill === undefined || agentStep.profiles === undefined || agentStep.writes === undefined || agentStep.conversation === undefined) {
      throw new Error(`Agent step "${step.id}" is missing required fields in its snapshot`);
    }
    return {
      stepRowId: row.id,
      runId: row.runId,
      taskId,
      stepId: step.id,
      label: step.label,
      attempt: row.attempt,
      lane: row.lane,
      lanes: agentStep.profiles.length,
      parallel: parallelStepIds(snapshot.steps).has(step.id),
      skill: { name: agentStep.skill, ...snapshot.skills[agentStep.skill] },
      modules: snapshot.modules,
      profile: { name: profileName, ...snapshot.profiles[profileName] },
      target: snapshot.target,
      conversation: agentStep.conversation,
      writes: agentStep.writes,
      verify: step.verify ?? null,
      comment,
      previous,
      retry,
    };
  },
};

const STEP_KINDS = { agent } satisfies Record<WorkflowStepKind, StepKind>;

/** Null for a kind this build does not know. */
export function stepKindOf(step: SnapshotStep): StepKind | null {
  const name = step.kind ?? 'agent';
  return isWorkflowStepKind(name) ? STEP_KINDS[name] : null;
}
