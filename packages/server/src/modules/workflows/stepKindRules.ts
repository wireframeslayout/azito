/** TOML fields belonging to each step kind. Shared graph fields are validated separately. */
export const STEP_KIND_RULES = {
  agent: {
    required: ['skill'],
    allowed: ['skill', 'writes', 'conversation', 'count', 'profiles', 'on_fail', 'max_retries', 'verify'],
    snapshotAllowed: ['skill', 'writes', 'conversation', 'profiles', 'onFail', 'maxRetries', 'verify'],
  },
} as const;

export type WorkflowStepKind = keyof typeof STEP_KIND_RULES;

export function isWorkflowStepKind(value: string): value is WorkflowStepKind {
  return Object.hasOwn(STEP_KIND_RULES, value);
}
