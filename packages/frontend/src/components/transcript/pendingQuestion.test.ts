import { describe, it, expect } from 'vitest';
import { answerableQuestion } from './pendingQuestion';
import type { PendingQuestion, PendingQuestionItem } from './transcriptTypes';

function makeQuestion(overrides: Partial<PendingQuestionItem> = {}): PendingQuestionItem {
  return { question: 'どれにしますか?', multiSelect: false, options: [{ label: 'はい' }, { label: 'いいえ' }], ...overrides };
}

function makePending(questions: PendingQuestionItem[], answerable = true): PendingQuestion {
  return { questions, answerable, openedAt: 1_000 };
}

describe('answerableQuestion', () => {
  it('サーバーが答えられると判定した 1 問は、その質問を返す', () => {
    const question = makeQuestion();
    expect(answerableQuestion(makePending([question]))).toBe(question);
  });

  it('サーバーが答えられないと判定した質問（複数選択・プレビューつき・選択肢が多い）は返さない', () => {
    expect(answerableQuestion(makePending([makeQuestion({ multiSelect: true })], false))).toBeNull();
  });

  it('answerable でも質問が 1 件でなければ返さない', () => {
    expect(answerableQuestion(makePending([makeQuestion(), makeQuestion()]))).toBeNull();
    expect(answerableQuestion(makePending([]))).toBeNull();
  });

  it('質問内容そのものが無い（バナー相当）なら null', () => {
    expect(answerableQuestion(null)).toBeNull();
  });
});
