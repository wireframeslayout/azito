/** What of a workflow decides whether it can be automated. */
export interface AutomationRuleWorkflow {
  standalone: boolean;
  target: { many: boolean };
  trigger: { allow: readonly string[]; events: readonly string[] };
  input: { kind: string };
}

/** What starts an automation and what it works on. */
export interface AutomationRuleChoice {
  trigger: 'schedule' | 'issue';
  target: 'fixed' | 'issues';
}

export type AutomationRuleCode =
  'workflow_not_standalone' | 'workflow_many_targets' | 'trigger_not_allowed' | 'target_needs_issues' | 'input_not_accepted';

export interface AutomationRuleProblem {
  field: 'workflow' | 'trigger.kind' | 'target.kind';
  code: AutomationRuleCode;
}

/** Why a workflow cannot be automated this way: the one rule the hub refuses by and the form greys out by. */
export function automationRuleProblems(
  workflow: AutomationRuleWorkflow, { trigger, target }: AutomationRuleChoice,
): AutomationRuleProblem[] {
  const problems: AutomationRuleProblem[] = [];
  if (!workflow.standalone) problems.push({ field: 'workflow', code: 'workflow_not_standalone' });
  if (workflow.target.many) problems.push({ field: 'workflow', code: 'workflow_many_targets' });
  const { allow, events } = workflow.trigger;
  const takesTrigger = trigger === 'schedule' ? allow.includes('schedule') : allow.includes('event') && events.includes('issue.labeled');
  if (!takesTrigger) problems.push({ field: 'trigger.kind', code: 'trigger_not_allowed' });
  if (trigger === 'issue' && target === 'fixed') problems.push({ field: 'target.kind', code: 'target_needs_issues' });
  const takes = target === 'issues' ? ['request'] : ['request', 'none'];
  if (!takes.includes(workflow.input.kind)) problems.push({ field: 'workflow', code: 'input_not_accepted' });
  return problems;
}
