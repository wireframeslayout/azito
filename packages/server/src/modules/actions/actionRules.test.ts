import { describe, expect, it } from 'vitest';
import { actionAnswerSchema } from '@azito/contract';
import { ActionError, type Action, type ActionAnswer, type ActionContent } from './Action';
import { assertAnswerFits, assertContent } from './actionRules';

const reason = { type: 'reason' as const, text: 'why' };
const quote = { type: 'quote' as const, text: 'said', source: 'the log' };
const options = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
const confirm: ActionContent = {
  kind: 'confirm', title: 'Which one', detail: '', options, recommended: 'a', evidence: [reason], irreversible: false, blocks: null,
};
const todo: ActionContent = { ...confirm, kind: 'todo', options: [], recommended: null };

function codeOf(work: () => unknown): string {
  try {
    work();
  } catch (err) {
    expect(err).toBeInstanceOf(ActionError);
    return (err as ActionError).code;
  }
  return 'accepted';
}

describe('assertContent', () => {
  it.each([
    ['no evidence', undefined],
    ['an empty list', []],
    ['a blank reason', [{ type: 'reason', text: ' \n\t ' }]],
    ['a blank quote', [{ ...quote, text: '  ' }]],
    ['a blank one next to a written one', [reason, { type: 'reason', text: ' ' }]],
  ])('refuses %s as evidence_required', (_name, evidence) => {
    expect(codeOf(() => assertContent({ ...confirm, evidence }))).toBe('evidence_required');
  });

  it.each([
    ['only a reason', [reason]],
    ['only a quote', [quote]],
    ['a quote with a link and a time', [{ ...quote, url: 'https://example.com/x', capturedAt: '2027-01-02T03:04:05Z' }]],
  ])('accepts %s', (_name, evidence) => {
    expect(codeOf(() => assertContent({ ...confirm, evidence }))).toBe('accepted');
  });

  it.each([
    ['a quote without a source', { evidence: [{ type: 'quote', text: 'said' }] }],
    ['a quote with a blank source', { evidence: [{ ...quote, source: ' ' }] }],
    ['a link that is not http', { evidence: [{ ...quote, url: 'javascript:alert(1)' }] }],
    ['a file link', { evidence: [{ ...quote, url: 'file:///etc/passwd' }] }],
    ['21 pieces of evidence', { evidence: Array.from({ length: 21 }, () => reason) }],
    ['a blank title', { title: '  ' }],
    ['a title of two lines', { title: 'one\ntwo' }],
    ['a title of 101 characters', { title: 'x'.repeat(101) }],
    ['one option', { options: [options[0]] }],
    ['seven options', { options: Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, label: 'l' })) }],
    ['the same id twice', { options: [options[0], options[0]] }],
    ['a blank label', { options: [options[0], { id: 'b', label: ' ' }] }],
    ['a recommendation that is no option', { recommended: 'z' }],
    ['no irreversible', { irreversible: undefined }],
  ])('refuses %s', (_name, change) => {
    expect(codeOf(() => assertContent({ ...confirm, ...change }))).toBe('invalid_action');
  });

  it.each([
    ['options', { options }],
    ['a recommendation', { recommended: 'a' }],
  ])('refuses a to-do with %s', (_name, change) => {
    expect(codeOf(() => assertContent({ ...todo, ...change }))).toBe('invalid_action');
    expect(codeOf(() => assertContent(todo))).toBe('accepted');
  });

  it('keeps what was written out of the message and details', () => {
    try {
      assertContent({ ...confirm, title: `secret${'x'.repeat(101)}` });
    } catch (err) {
      expect(JSON.stringify([(err as ActionError).message, (err as ActionError).details])).not.toContain('secret');
      return;
    }
    throw new Error('accepted');
  });
});

describe('assertAnswerFits', () => {
  const action = (content: ActionContent) => content as Action;

  it.each<[string, ActionContent, ActionAnswer, string]>([
    ['an option', confirm, { action: 'choose', optionId: 'b' }, 'accepted'],
    ['a free answer', confirm, { action: 'comment', comment: 'other' }, 'accepted'],
    ['an unknown option', confirm, { action: 'choose', optionId: 'z' }, 'invalid_answer'],
    ['done for a confirmation', confirm, { action: 'done' }, 'invalid_answer'],
    ['done for a to-do', todo, { action: 'done' }, 'accepted'],
    ['a choice for a to-do', todo, { action: 'choose', optionId: 'a' }, 'invalid_answer'],
    ['a free answer for a to-do', todo, { action: 'comment', comment: 'x' }, 'invalid_answer'],
  ])('%s', (_name, content, answer, expected) => {
    expect(codeOf(() => assertAnswerFits(action(content), answer))).toBe(expected);
  });

  it('has a schema that refuses blank comments', () => {
    expect(actionAnswerSchema.safeParse({ action: 'comment', comment: '  ' }).success).toBe(false);
    expect(actionAnswerSchema.safeParse({ action: 'done' }).success).toBe(true);
  });
});
