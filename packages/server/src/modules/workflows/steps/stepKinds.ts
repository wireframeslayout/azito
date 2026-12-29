import type { SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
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
    return {
      stepRowId: row.id,
      runId: row.runId,
      taskId,
      stepId: step.id,
      label: step.label,
      attempt: row.attempt,
      lane: row.lane,
      lanes: step.profiles.length,
      skill: { name: step.skill, ...snapshot.skills[step.skill] },
      modules: snapshot.modules,
      profile: { name: profileName, ...snapshot.profiles[profileName] },
      target: snapshot.target,
      conversation: step.conversation,
      writes: step.writes,
      verify: step.verify ?? null,
      comment,
      previous,
      retry,
    };
  },
};

const STEP_KINDS: Readonly<Record<string, StepKind>> = { agent };

/** Null for a kind this build does not know. */
export function stepKindOf(step: SnapshotStep): StepKind | null {
  const name = step.kind ?? 'agent';
  return Object.hasOwn(STEP_KINDS, name) ? STEP_KINDS[name] : null;
}
