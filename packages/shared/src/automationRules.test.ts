import { describe, expect, it } from 'vitest';
import { automationRuleProblems, type AutomationRuleChoice, type AutomationRuleWorkflow } from './automationRules';

const workflow = (changed: Partial<AutomationRuleWorkflow> = {}): AutomationRuleWorkflow => ({
  standalone: true,
  target: { many: false },
  trigger: { allow: ['now', 'schedule', 'event'], events: ['issue.labeled'] },
  input: { kind: 'request' },
  ...changed,
});

describe('automationRuleProblems', () => {
  const timeFixed: AutomationRuleChoice = { trigger: 'schedule', target: 'fixed' };
  const issueIssues: AutomationRuleChoice = { trigger: 'issue', target: 'issues' };

  it.each([
    ['time with a fixed request', workflow(), timeFixed, []],
    ['time over issues', workflow(), { trigger: 'schedule', target: 'issues' }, []],
    ['issues over issues', workflow(), issueIssues, []],
    ['issues with a fixed request', workflow(), { trigger: 'issue', target: 'fixed' }, ['target_needs_issues']],
    ['one run by others only', workflow({ standalone: false }), timeFixed, ['workflow_not_standalone']],
    ['one over many', workflow({ target: { many: true } }), timeFixed, ['workflow_many_targets']],
    ['no start by time', workflow({ trigger: { allow: ['event'], events: ['issue.labeled'] } }), timeFixed, ['trigger_not_allowed']],
    ['no start by issue', workflow({ trigger: { allow: ['schedule'], events: [] } }), issueIssues, ['trigger_not_allowed']],
    ['an event that is not a labelled issue', workflow({ trigger: { allow: ['event'], events: [] } }), issueIssues, ['trigger_not_allowed']],
    ['no input, fixed', workflow({ input: { kind: 'none' } }), timeFixed, []],
    ['no input, issues', workflow({ input: { kind: 'none' } }), issueIssues, ['input_not_accepted']],
    ['a pull request as input', workflow({ input: { kind: 'pr' } }), timeFixed, ['input_not_accepted']],
  ] as const)('%s', (_, given, choice, codes) => {
    expect(automationRuleProblems(given, choice).map((found) => found.code)).toEqual(codes);
  });
});
