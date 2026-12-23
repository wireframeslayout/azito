import { useCallback, useEffect, useRef, useState } from 'react';
import { apiWithStatus } from '../../api/client';
import { isErrorResponse } from './transcriptFormat';
import type { PendingQuestion, PendingQuestionItem, TranscriptErrorResponse } from './transcriptTypes';

/** 回答を送ってから、端末の画面が進んだ（会話の記録に新しい行が現れてカードが外れる）ことを待つ時間。 */
export const ANSWER_CONFIRM_TIMEOUT_MS = 20_000;

/**
 * 送れなかった理由。'stale' は質問がすでに閉じていた、'screenGone' は端末がもう質問の画面ではなかった、'screenUnreadable' は画面を読めず送らなかった、
 * 'screenChanged' は端末の表示が見せていたものから変わっていて送らなかった（読み直した内容にカードを差し替える）、
 * 'incomplete' はまとめて答える途中で端末の画面が想定と違い、確定せずに止めた（もう一度送ると、最初の質問から入れ直す）。
 */
export type AnswerFailure = 'stale' | 'screenGone' | 'screenUnreadable' | 'screenChanged' | 'incomplete' | 'request';

interface SubmissionBase {
  windowId: number;
  paneId: string;
  /** 答えた質問の追跡の鍵（識別子があればそれ。pendingQuestion.ts の questionKeyOf）。送信の経過をこの質問に結びつける。 */
  questionKey: string;
  /** 答えた質問の識別子。サーバーはいまの質問の識別子と照合し、違えば何も送らない。古いフックの質問は無い。 */
  toolUseId?: string;
  /** 1 問に答えたときのカードが出していた画面のピッカーの指紋。サーバーは送る直前の画面がこれと同じと確かめてから番号を送る。まとめて答えたときは無い。 */
  fingerprint?: string;
  /** カードを据え置くために、答えた質問そのものを持つ。 */
  questions: PendingQuestionItem[];
  /** 質問ごとに選んだ選択肢（0 始まり）。 */
  choices: number[][];
  /** 送信を始めたときの会話エントリ件数。これより増えたら端末が進んだとみなして据え置きを終える。 */
  entryCount: number;
}

/** 回答 1 件の送信の経過。送信を始めた時点から持ち、カードの取り付け・取り外しでは消えない。 */
export type AnswerSubmission = SubmissionBase & (
  | { phase: 'sending' }
  | { phase: 'sent'; confirmBy: number }
  | { phase: 'unconfirmed' }
  | { phase: 'failed'; reason: AnswerFailure }
);

/**
 * もう一度送れる送信か。画面を読めない・端末の表示が変わっていて何も送っていないと確かな失敗と、まとめて答える途中で確定せずに止めた失敗だけが対象。ほかの失敗（質問が閉じた・端末が質問の画面でなかった・
 * 通信の失敗で送れたか分からない）は、再送すると数字が次の入力欄へ混入しうるので再送させない。
 */
export function canRetryAnswer(submission: AnswerSubmission): boolean {
  return submission.phase === 'failed' && (submission.reason === 'screenUnreadable' || submission.reason === 'screenChanged' || submission.reason === 'incomplete');
}

export interface AnswerRequest {
  questions: PendingQuestionItem[];
  questionKey: string;
  toolUseId?: string;
  fingerprint?: string;
  choices: number[][];
  entryCount: number;
}

/** サーバーが「端末の表示が変わっていた」と返したときの本文: 読み直したいまの質問（画面のピッカーつき）を添える。 */
interface ScreenChangedBody extends TranscriptErrorResponse {
  pendingQuestion?: PendingQuestion;
}

interface AnswerSubmissionApi {
  /** この窓・ペインの送信。無ければ null。 */
  submission: AnswerSubmission | null;
  /** 回答を送る。送信中・送信済みの間は何もしない（二重送信しない）。送れなかったと確かな失敗（canRetryAnswer）のあとだけ、もう一度送れる。 */
  submit: (request: AnswerRequest) => void;
  /** 別の会話に切り替わったとき、前の会話の送信を捨てる。 */
  reset: () => void;
}

/** 1 問は画面のピッカーの番号と指紋、まとめて答えるときは質問ごとの番号。番号は 1 始まり。 */
function answerPayload({ fingerprint, choices }: AnswerRequest) {
  return fingerprint === undefined
    ? { action: 'answer_set', answers: choices.map((chosen) => chosen.map((index) => index + 1)) }
    : { action: 'answer', key: String(choices[0][0] + 1), fingerprint };
}

function failureOf(status: number, body: { ok: true } | TranscriptErrorResponse): AnswerFailure {
  const error = isErrorResponse(body) ? body.error : undefined;
  if (status === 409 && error === 'question_screen_gone') return 'screenGone';
  if (status === 409 && error === 'question_screen_changed') return 'screenChanged';
  if (status === 409 && error === 'question_answer_incomplete') return 'incomplete';
  if (status === 503 && error === 'question_screen_unreadable') return 'screenUnreadable';
  return status === 409 ? 'stale' : 'request';
}

/**
 * AskUserQuestion への回答の送信を、カードの外（ConversationView）で持つ。サーバーは回答を受け付けた時点で質問を閉じるため、
 * 応答より先に定期の読み直しが「質問は無くなった」と返すことがあり、カードがアンマウントされても、送ったこと・
 * 選んだ答え・確認の期限が消えてはならない（作り直されたカードが初めの状態に戻り、もう一度選べてしまう）。
 * 確認の期限は、送信が受理された時点から ANSWER_CONFIRM_TIMEOUT_MS。
 */
export function useAnswerSubmission(windowId: number, paneId: string, onQuestionChanged: (pendingQuestion: PendingQuestion) => void): AnswerSubmissionApi {
  const [stored, setStored] = useState<AnswerSubmission | null>(null);
  // 会話（窓・ペイン）の世代。切り替え・reset のたびに進め、送信を始めたときの世代と違う応答は、カードの差し替えに使わない
  // （切り替えたあとに届いた古い応答が、切り替え先の会話へ前の会話の質問を入れてしまう）。
  const conversationEpochRef = useRef(0);
  useEffect(() => {
    conversationEpochRef.current += 1;
  }, [windowId, paneId]);
  const submission = stored !== null && stored.windowId === windowId && stored.paneId === paneId ? stored : null;

  const confirmBy = submission?.phase === 'sent' ? submission.confirmBy : null;
  const sentQuestionKey = submission?.questionKey;
  useEffect(() => {
    if (confirmBy === null) return undefined;
    const timer = setTimeout(() => {
      setStored((current) => (current?.phase === 'sent' && current.questionKey === sentQuestionKey ? { ...current, phase: 'unconfirmed' } : current));
    }, Math.max(0, confirmBy - Date.now()));
    return () => clearTimeout(timer);
  }, [confirmBy, sentQuestionKey]);

  const settle = (questionKey: string, next: (current: AnswerSubmission) => AnswerSubmission): void => {
    setStored((current) => (current?.questionKey === questionKey && current.phase === 'sending' ? next(current) : current));
  };

  const submit = (request: AnswerRequest): void => {
    if (submission !== null && submission.questionKey === request.questionKey && !canRetryAnswer(submission)) return;
    const base: SubmissionBase = { windowId, paneId, ...request };
    const startedIn = conversationEpochRef.current;
    setStored({ ...base, phase: 'sending' });
    void (async () => {
      let failure: AnswerFailure | null;
      try {
        const { status, body } = await apiWithStatus<{ ok: true } | ScreenChangedBody>(
          '/transcripts/window-signal',
          { method: 'POST', body: JSON.stringify({ windowId, paneId, ...answerPayload(request), ...(request.toolUseId === undefined ? {} : { toolUseId: request.toolUseId }) }) },
        );
        failure = status === 200 && !isErrorResponse(body) ? null : failureOf(status, body);
        // 端末の表示が変わっていたら、サーバーが読み直した内容でカードを差し替える（選択は外れ、選び直させる）。
        if ((failure === 'screenChanged' || failure === 'incomplete') && conversationEpochRef.current === startedIn && 'pendingQuestion' in body && body.pendingQuestion !== undefined) onQuestionChanged(body.pendingQuestion);
      } catch {
        failure = 'request';
      }
      settle(request.questionKey, (current) => (failure === null
        ? { ...current, phase: 'sent', confirmBy: Date.now() + ANSWER_CONFIRM_TIMEOUT_MS }
        : { ...current, phase: 'failed', reason: failure }));
    })();
  };

  // 会話の切り替えで走る effect の依存に入るので、参照を保つ。
  const reset = useCallback(() => {
    conversationEpochRef.current += 1;
    setStored(null);
  }, []);

  return { submission, submit, reset };
}
