import { describe, expect, it } from 'vitest';
import { takenChoice, targetRefusal, triggerRefusal, workflowRefusal } from './combinations';

const workflow = (allow: string[], input = 'request') => ({ standalone: true, target: { many: false }, trigger: { allow, events: ['issue.labeled'] }, input: { kind: input } });

describe('what the form lets be chosen', () => {
  it('refuses a workflow only when no choice goes', () => {
    expect(workflowRefusal(workflow(['schedule']))).toBeNull();
    expect(workflowRefusal(workflow(['now']))).toBe('trigger_not_allowed');
    expect(workflowRefusal(workflow(['schedule'], 'pr'))).not.toBeNull();
  });

  it('says why a trigger or a target cannot be had', () => {
    expect(triggerRefusal(workflow(['schedule']), 'issue')).toBe('trigger_not_allowed');
    expect(targetRefusal(workflow(['event']), { trigger: 'issue', target: 'fixed' })).toBe('target_needs_issues');
  });

  it('moves to a choice the workflow takes', () => {
    expect(takenChoice(workflow(['event']), { trigger: 'schedule', target: 'fixed' })).toEqual({ trigger: 'issue', target: 'issues' });
    expect(takenChoice(workflow(['schedule']), { trigger: 'schedule', target: 'fixed' })).toEqual({ trigger: 'schedule', target: 'fixed' });
  });
});
