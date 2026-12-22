import { describe, expect, it } from 'vitest';
import { interactionContentFromToolInput, toolUseIdSchema } from './interactionContent';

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
