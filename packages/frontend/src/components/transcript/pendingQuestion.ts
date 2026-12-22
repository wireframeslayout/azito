import type { PendingQuestion, PendingQuestionItem, PendingQuestionScreen } from './transcriptTypes';

/** 回答カードに出す質問（画面から読んだピッカー）と、回答に添えるもの。 */
export interface AnswerCardQuestion {
  /** カードに出す質問。選択肢の並びは画面の番号順（index + 1 が送る数字キー）。 */
  question: PendingQuestionItem;
  /** 画面のピッカーの指紋。回答に添える。 */
  fingerprint: string;
  /** 質問の追跡の鍵（識別子があればそれ、無ければ質問を知った時刻）。回答の送信の経過をこの質問に結びつける。 */
  questionKey: string;
  /** 質問の識別子。古いフックの質問は無い。 */
  toolUseId?: string;
}

/** 画面から読んだピッカーを、カード・端末誘導のカードが描く質問の形にする。 */
export function screenQuestionItem(screen: PendingQuestionScreen): PendingQuestionItem {
  return {
    question: screen.question,
    ...(screen.header === '' ? {} : { header: screen.header }),
    multiSelect: false,
    options: screen.options.map((option) => ({ label: option.label, ...(option.description === null ? {} : { description: option.description }) })),
  };
}

/** 質問の追跡の鍵。識別子の無い質問（古いフック）は、質問を知った時刻（同じ質問の間は変わらない）で代える。 */
export function questionKeyOf(pendingQuestion: PendingQuestion): string {
  return pendingQuestion.toolUseId ?? `open:${pendingQuestion.openedAt}`;
}

/**
 * チャットから答えられる質問を取り出す。判定そのものはサーバーが行い（`answerable`。回答の受け付けも同じ判定）、答えられるのは画面から読み取れた
 * ピッカーだけ。答えられない形（複数の質問・複数選択・プレビューつき・画面を読めない）は null で、呼び出し側は質問を表示したうえで端末での回答へ誘導する。
 */
export function answerableCardQuestion(pendingQuestion: PendingQuestion | null): AnswerCardQuestion | null {
  if (pendingQuestion === null || !pendingQuestion.answerable || pendingQuestion.screen === undefined) return null;
  return {
    question: screenQuestionItem(pendingQuestion.screen),
    fingerprint: pendingQuestion.screen.fingerprint,
    questionKey: questionKeyOf(pendingQuestion),
    ...(pendingQuestion.toolUseId === undefined ? {} : { toolUseId: pendingQuestion.toolUseId }),
  };
}

/** 端末への誘導のカードに出す質問。ハブが持つ内容を優先し（複数の質問は全部）、無ければ画面から読んだピッカー。 */
export function terminalCardQuestions(pendingQuestion: PendingQuestion): PendingQuestionItem[] {
  if (pendingQuestion.questions.length > 0) return pendingQuestion.questions;
  return pendingQuestion.screen === undefined ? [] : [screenQuestionItem(pendingQuestion.screen)];
}
