import type { Definition } from '../workflows/definitions/useDefinitions';

export interface SkillUse {
  workflow: string;
  label: string;
  /** The labels of the steps that use it. */
  steps: string[];
}

/** Which steps of which workflows use the skill. */
export function skillUses(definitions: readonly Definition[], skill: string): SkillUse[] {
  return definitions.flatMap(({ workflow }) => {
    const steps = workflow.steps.filter((step) => step.kind === 'agent' && step.skill === skill).map((step) => step.label);
    return steps.length > 0 ? [{ workflow: workflow.name, label: workflow.label || workflow.name, steps }] : [];
  });
}
