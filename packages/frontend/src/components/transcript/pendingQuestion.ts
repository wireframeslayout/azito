import { canRetryAnswer, type AnswerSubmission } from './useAnswerSubmission';
import type { PendingQuestion, PendingQuestionItem, PendingQuestionScreen } from './transcriptTypes';

/** 回答カードに出す質問（画面から読んだピッカー）と、回答に添えるもの。 */
export interface AnswerCardQuestion {
  /** カードに出す質問。選択肢の並びは画面の番号順（index + 1 がその選択肢の数字キー）。 */
  questions: PendingQuestionItem[];
  /** 1 問を画面のピッカーで答えるとき、その指紋（回答に添える）。まとめて答えるときは無い（サーバーが質問の内容と画面を照らす）。 */
  fingerprint?: string;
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
 * ピッカーだけ。答えられない形（プレビューつき・画面を読めない・古い版の複数の質問など）は null で、呼び出し側は質問を表示したうえで端末での回答へ誘導する。
 */
export function answerableCardQuestion(pendingQuestion: PendingQuestion | null): AnswerCardQuestion | null {
  if (pendingQuestion === null || !pendingQuestion.answerable || pendingQuestion.screen === undefined) return null;
  return {
    ...(pendingQuestion.answersAsSet
      ? { questions: pendingQuestion.questions }
      : { questions: [screenQuestionItem(pendingQuestion.screen)], fingerprint: pendingQuestion.screen.fingerprint }),
    questionKey: questionKeyOf(pendingQuestion),
    ...(pendingQuestion.toolUseId === undefined ? {} : { toolUseId: pendingQuestion.toolUseId }),
  };
}

/** 会話に出すカード: 答えられる質問か、送ったあとの据え置き（送信の経過が持つ質問）か、端末への誘導か、無いか。 */
export interface CardSelection {
  /** 回答カードに出すもの（質問の鍵・指紋・質問そのもの）。 */
  card: AnswerCardQuestion | AnswerSubmission | null;
  /** 答えられない形の質問があるとき、その質問（回答カードが無いときに、端末への誘導として出す）。 */
  terminalQuestion: PendingQuestion | null;
}

/**
 * 会話に出すカードを決める。オープン中の質問のうち答えられる形のもの（サーバーの判定）を優先し、無ければ送信直後の据え置き
 * （会話の記録に新しいエントリが届くまで、送信後の姿を残し、失敗の理由も読めるようにする）。ただし、再送できる失敗（画面を読めない・表示が変わった）の据え置きは、
 * 質問がいまも出ているのに答えられる画面が無いとき（端末への誘導になった・内容も画面も無くバナーだけになった）は出さない: 再送しても答えられないカードで、
 * 誘導やバナーを隠さないため。質問が閉じたあと（`pendingInteraction` が偽）の送信結果の表示とは区別する。
 */
export function selectCard(pendingQuestion: PendingQuestion | null, pendingInteraction: boolean, submission: AnswerSubmission | null, entryCount: number): CardSelection {
  const live = answerableCardQuestion(pendingQuestion);
  const terminalQuestion = live === null && pendingQuestion !== null ? pendingQuestion : null;
  const stillAsking = terminalQuestion !== null || (live === null && pendingInteraction);
  const lingers = submission !== null && entryCount <= submission.entryCount && !(stillAsking && canRetryAnswer(submission));
  return { card: live ?? (lingers ? submission : null), terminalQuestion };
}

/** 端末への誘導のカードに出す質問。ハブが持つ内容を優先し（複数の質問は全部）、無ければ画面から読んだピッカー。 */
export function terminalCardQuestions(pendingQuestion: PendingQuestion): PendingQuestionItem[] {
  if (pendingQuestion.questions.length > 0) return pendingQuestion.questions;
  return pendingQuestion.screen === undefined ? [] : [screenQuestionItem(pendingQuestion.screen)];
}
