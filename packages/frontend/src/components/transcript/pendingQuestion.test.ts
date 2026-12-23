import { describe, it, expect } from 'vitest';
import { answerableCardQuestion, questionKeyOf, screenQuestionItem, selectCard, terminalCardQuestions } from './pendingQuestion';
import type { AnswerSubmission } from './useAnswerSubmission';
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
    expect(answerableCardQuestion(makePending())).toEqual({ questions: [screenQuestionItem(screen)], fingerprint: 'f'.repeat(64), questionKey: 'toolu_01ABC', toolUseId: 'toolu_01ABC' });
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

  it('takes the questions of the hook, and no fingerprint, when they are answered all at once', () => {
    const questions = [{ question: 'a?', multiSelect: false, options: [{ label: 'x' }] }, { question: 'b?', multiSelect: true, options: [{ label: 'y' }] }];
    expect(answerableCardQuestion(makePending({ questions, answersAsSet: true }))).toEqual({ questions, questionKey: 'toolu_01ABC', toolUseId: 'toolu_01ABC' });
  });

  it('does not take the hook\'s content for a single question: only what the screen shows is answered', () => {
    const hook = { question: 'フックの質問', multiSelect: false, options: [{ label: 'x' }] };
    expect(answerableCardQuestion(makePending({ questions: [hook] }))?.questions[0].question).toBe('好きな季節は?');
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

describe('selectCard', () => {
  const submissionOf = (overrides: Partial<AnswerSubmission> = {}): AnswerSubmission => ({
    windowId: 7, paneId: '%3', questionKey: 'toolu_01ABC', toolUseId: 'toolu_01ABC', fingerprint: 'f'.repeat(64), questions: [screenQuestionItem(screen)], choices: [[0]], entryCount: 5, phase: 'failed', reason: 'screenUnreadable',
    ...overrides,
  } as AnswerSubmission);
  const terminalOnly = makePending({ answerable: false, terminalOnlyReason: 'screen_unreadable', screen: undefined });

  it('shows the live card for a question that can be answered, whatever was sent before', () => {
    expect(selectCard(makePending(), true, submissionOf(), 5).card).toMatchObject({ fingerprint: 'f'.repeat(64), questionKey: 'toolu_01ABC' });
  });

  it('keeps the card of what was sent while the log has not moved on and the question is gone, and drops it once an entry arrived', () => {
    expect(selectCard(null, false, submissionOf({ phase: 'sent', confirmBy: 1 } as Partial<AnswerSubmission>), 5).card).not.toBeNull();
    expect(selectCard(null, false, submissionOf({ phase: 'sent', confirmBy: 1 } as Partial<AnswerSubmission>), 6).card).toBeNull();
  });

  it('shows the terminal guidance instead of a failed card that can be sent again, when the question now is one that cannot be answered from the chat (the screen stayed unreadable)', () => {
    const selection = selectCard(terminalOnly, true, submissionOf(), 5);
    expect(selection.card).toBeNull();
    expect(selection.terminalQuestion).toBe(terminalOnly);
    expect(selectCard(terminalOnly, true, submissionOf({ reason: 'screenChanged' } as Partial<AnswerSubmission>), 5).card).toBeNull();
  });

  it('still keeps a failure that cannot be sent again (it may have been sent) in front of the terminal guidance', () => {
    expect(selectCard(terminalOnly, true, submissionOf({ reason: 'request' } as Partial<AnswerSubmission>), 5).card).not.toBeNull();
  });

  it('does not show a failed card that can be sent again while a question is still asked and no screen can answer it (the hub has neither content nor a readable screen)', () => {
    const retryable = submissionOf();
    expect(selectCard(null, true, retryable, 5).card).toBeNull();
    expect(selectCard(null, true, submissionOf({ reason: 'screenChanged' } as Partial<AnswerSubmission>), 5).card).toBeNull();
    expect(selectCard(null, true, submissionOf({ reason: 'request' } as Partial<AnswerSubmission>), 5).card).not.toBeNull();
    // 質問が閉じたあと（pendingInteraction が偽）は、送信結果の表示を据え置く。
    expect(selectCard(null, false, retryable, 5).card).not.toBeNull();
  });
});
