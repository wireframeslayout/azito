import { describe, expect, it } from 'vitest';
import { digitKeyBlocker, interactionContentFromToolInput, screenMatchText, toolUseIdSchema, type InteractionContent } from './interactionContent';

describe('interactionContentFromToolInput', () => {
  it('maps a raw AskUserQuestion input the way the hook does (preview becomes hasPreview, optional fields stay out)', () => {
    expect(interactionContentFromToolInput({
      questions: [{ question: 'どれ?', header: '選択', multiSelect: true, options: [{ label: 'A', description: 'a', preview: '<pre/>' }, { label: 'B' }] }],
    })).toEqual({
      toolName: 'AskUserQuestion',
      questions: [{ question: 'どれ?', header: '選択', multiSelect: true, options: [{ label: 'A', description: 'a', hasPreview: true }, { label: 'B', hasPreview: false }] }],
    });
  });

  it('reads an omitted multiSelect as single select', () => {
    expect(interactionContentFromToolInput({ questions: [{ question: 'q', options: [{ label: 'a' }] }] })?.questions[0].multiSelect).toBe(false);
  });

  it.each([[undefined], [null], ['x'], [{}], [{ questions: [] }], [{ questions: [{ question: 'q' }] }], [{ questions: [{ question: '', options: [{ label: 'a' }] }] }], [{ questions: [{ question: 'q', options: [] }] }]])(
    'is null for an input that is not a usable AskUserQuestion input: %j',
    (input) => { expect(interactionContentFromToolInput(input)).toBeNull(); },
  );

  it('is null for a question over the hub limits (shown in the terminal, not cut)', () => {
    expect(interactionContentFromToolInput({ questions: [{ question: 'x'.repeat(5000), options: [{ label: 'a' }] }] })).toBeNull();
  });
});

describe('toolUseIdSchema', () => {
  it.each([['toolu_01AbC-9_x'], ['toolu_bdrk_01ABC'], ['call:1.2']])('accepts %s', (id) => { expect(toolUseIdSchema.safeParse(id).success).toBe(true); });
  it.each([[''], ['has space'], ['a"b'], ['x'.repeat(201)], [5], [null]])('rejects %j', (id) => { expect(toolUseIdSchema.safeParse(id).success).toBe(false); });
});

describe('digitKeyBlocker: a question the screen could never be checked against', () => {
  const content = (question: string, labels: string[]): InteractionContent => ({ toolName: 'AskUserQuestion', questions: [{ question, multiSelect: false, options: labels.map((label) => ({ label })) }] });

  it('is answerable with symbols and emoji, which are compared as they are', () => {
    expect(digitKeyBlocker(content('？？？', ['👍', '👎']))).toBeNull();
    expect(digitKeyBlocker(content('Which?', ['C++', 'C#']))).toBeNull();
  });

  it('is terminal-only (unmatchable) when the question text or a label is nothing but whitespace', () => {
    expect(digitKeyBlocker(content('   \n ', ['a', 'b']))).toBe('unmatchable');
    expect(digitKeyBlocker(content('Which?', ['a', ' \u3000 ']))).toBe('unmatchable');
  });

  it('keeps the earlier reasons first', () => {
    expect(digitKeyBlocker(content(' ', []))).toBe('option_count');
  });
});

describe('screenMatchText', () => {
  it('trims and makes every whitespace run (a line break, a full-width space) one space, keeping where it is and every other character', () => {
    expect(screenMatchText('  a b\n c\u3000d ')).toBe('a b c d');
    expect(screenMatchText('/ab')).not.toBe(screenMatchText('/a b'));
    expect(screenMatchText('👍 *x* `y` …')).toBe('👍 *x* `y` …');
  });
});
