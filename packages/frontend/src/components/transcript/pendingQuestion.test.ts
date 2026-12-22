import { describe, it, expect } from 'vitest';
import { answerableCardQuestion, questionKeyOf, screenQuestionItem, terminalCardQuestions } from './pendingQuestion';
import type { PendingQuestion, PendingQuestionScreen } from './transcriptTypes';

const screen: PendingQuestionScreen = {
  header: '季節',
  question: '好きな季節は?',
  options: [{ number: 1, label: '春', description: '桜' }, { number: 2, label: '夏', description: null }],
  fingerprint: 'f'.repeat(64),
};

function makePending(overrides: Partial<PendingQuestion> = {}): PendingQuestion {
  return { questions: [], screen, answerable: true, openedAt: 1_000, toolUseId: 'toolu_01ABC', ...overrides };
}

describe('screenQuestionItem', () => {
  it('makes the card\'s question from the picker read from the screen: the header, the text, the options in the order of their numbers, a description only where there is one', () => {
    expect(screenQuestionItem(screen)).toEqual({
      question: '好きな季節は?',
      header: '季節',
      multiSelect: false,
      options: [{ label: '春', description: '桜' }, { label: '夏' }],
    });
  });

  it('has no header chip text when the screen\'s header is empty (the card then shows its default label)', () => {
    expect(screenQuestionItem({ ...screen, header: '' }).header).toBeUndefined();
  });
});

describe('answerableCardQuestion', () => {
  it('returns the screen\'s question with its fingerprint and the ID', () => {
    expect(answerableCardQuestion(makePending())).toEqual({ question: screenQuestionItem(screen), fingerprint: 'f'.repeat(64), questionKey: 'toolu_01ABC', toolUseId: 'toolu_01ABC' });
  });

  it('answers a question that has no ID (an older hook) too, keyed by when the hub learned of it', () => {
    const { toolUseId: _toolUseId, ...withoutId } = makePending();
    const card = answerableCardQuestion(withoutId);
    expect(card).toMatchObject({ questionKey: 'open:1000', fingerprint: 'f'.repeat(64) });
    expect(card).not.toHaveProperty('toolUseId');
  });

  it('does not return a question the server says is terminal-only, nor one whose picker was not read', () => {
    expect(answerableCardQuestion(makePending({ answerable: false, terminalOnlyReason: 'multi_select' }))).toBeNull();
    expect(answerableCardQuestion(makePending({ screen: undefined }))).toBeNull();
    expect(answerableCardQuestion(null)).toBeNull();
  });

  it('does not take the hook\'s content for the card: only what the screen shows is answered', () => {
    const hook = { question: 'フックの質問', multiSelect: false, options: [{ label: 'x' }] };
    expect(answerableCardQuestion(makePending({ questions: [hook] }))?.question.question).toBe('好きな季節は?');
  });
});

describe('terminalCardQuestions', () => {
  it('shows every question the hub holds when it has any (several questions are all shown)', () => {
    const questions = [{ question: 'a?', multiSelect: false, options: [{ label: 'x' }] }, { question: 'b?', multiSelect: true, options: [{ label: 'y' }] }];
    expect(terminalCardQuestions(makePending({ questions, answerable: false }))).toBe(questions);
  });

  it('shows the picker read from the screen when the hub holds no content, and nothing when it has neither', () => {
    expect(terminalCardQuestions(makePending({ answerable: false }))).toEqual([screenQuestionItem(screen)]);
    expect(terminalCardQuestions(makePending({ screen: undefined, answerable: false }))).toEqual([]);
  });
});

describe('questionKeyOf', () => {
  it('is the ID when there is one, else the time the hub learned of the question', () => {
    expect(questionKeyOf(makePending())).toBe('toolu_01ABC');
    expect(questionKeyOf(makePending({ toolUseId: undefined }))).toBe('open:1000');
  });
});
