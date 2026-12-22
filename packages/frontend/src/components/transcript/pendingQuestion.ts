import type { PendingQuestion, PendingQuestionItem } from './transcriptTypes';

/**
 * チャットから答えられる質問を取り出す。判定そのものはサーバー（isDigitKeyAnswerable）が行い、
 * `answerable` で返す — 回答の受け付けも同じ判定なので、画面とサーバーで条件が食い違わない。
 * 答えられない形（複数の質問・複数選択・プレビューつき・選択肢が9個を超える）は null で、
 * 呼び出し側は質問を表示したうえで端末での回答へ誘導する。
 */
export function answerableQuestion(pendingQuestion: PendingQuestion | null): PendingQuestionItem | null {
  if (pendingQuestion === null || !pendingQuestion.answerable || pendingQuestion.questions.length !== 1) return null;
  return pendingQuestion.questions[0];
}

/** チャットの回答カードに出す質問（内容と、回答に添える識別子）。識別子の無い質問（古いフック）は、サーバーも答えられないと判定するが、ここでも出さない。 */
export function answerableCardQuestion(pendingQuestion: PendingQuestion | null): { question: PendingQuestionItem; toolUseId: string } | null {
  const question = answerableQuestion(pendingQuestion);
  return question !== null && pendingQuestion?.toolUseId !== undefined ? { question, toolUseId: pendingQuestion.toolUseId } : null;
}
