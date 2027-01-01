import { automationRuleProblems, type AutomationRuleChoice, type AutomationRuleCode, type AutomationRuleWorkflow } from '@azito/shared';

const COMBINATIONS: readonly AutomationRuleChoice[] = [
  { trigger: 'schedule', target: 'fixed' },
  { trigger: 'schedule', target: 'issues' },
  { trigger: 'issue', target: 'issues' },
  { trigger: 'issue', target: 'fixed' },
];

const firstCode = (workflow: AutomationRuleWorkflow, choice: AutomationRuleChoice): AutomationRuleCode | null => (
  automationRuleProblems(workflow, choice)[0]?.code ?? null
);

/** Why none of the choices goes: null when one of them does. */
function allRefused(workflow: AutomationRuleWorkflow, choices: readonly AutomationRuleChoice[]): AutomationRuleCode | null {
  const codes = choices.map((choice) => firstCode(workflow, choice));
  return codes.every((code) => code !== null) ? codes[0] : null;
}

/** Why the workflow cannot be automated at all. */
export const workflowRefusal = (workflow: AutomationRuleWorkflow) => allRefused(workflow, COMBINATIONS);

export const triggerRefusal = (workflow: AutomationRuleWorkflow, trigger: AutomationRuleChoice['trigger']) => (
  allRefused(workflow, COMBINATIONS.filter((choice) => choice.trigger === trigger))
);

export const targetRefusal = (workflow: AutomationRuleWorkflow, choice: AutomationRuleChoice) => firstCode(workflow, choice);

/** The choice as it is, or the first that the workflow takes; unchanged when it takes none. */
export function takenChoice(workflow: AutomationRuleWorkflow, choice: AutomationRuleChoice): AutomationRuleChoice {
  if (firstCode(workflow, choice) === null) return choice;
  return COMBINATIONS.find((candidate) => candidate.trigger === choice.trigger && firstCode(workflow, candidate) === null)
    ?? COMBINATIONS.find((candidate) => firstCode(workflow, candidate) === null)
    ?? choice;
}
