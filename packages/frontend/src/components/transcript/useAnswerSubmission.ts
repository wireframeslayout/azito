import { useCallback, useEffect, useState } from 'react';
import { apiWithStatus } from '../../api/client';
import { isErrorResponse } from './transcriptFormat';
import type { PendingQuestionItem, TranscriptErrorResponse } from './transcriptTypes';

/** 回答を送ってから、端末の画面が進んだ（会話の記録に新しい行が現れてカードが外れる）ことを待つ時間。 */
export const ANSWER_CONFIRM_TIMEOUT_MS = 20_000;

/** 送れなかった理由。'stale' は質問がすでに閉じていた、'screenGone' は端末がもう質問の画面ではなかった、'screenUnreadable' は画面を読めず送らなかった、'screenMismatch' は端末に別の質問が出ていて送らなかった。 */
export type AnswerFailure = 'stale' | 'screenGone' | 'screenUnreadable' | 'screenMismatch' | 'request';

interface SubmissionBase {
  windowId: number;
  paneId: string;
  /** 答えた質問の識別子（pendingQuestion.toolUseId）。サーバーはいまの質問の識別子と照合し、違えば何も送らない。 */
  toolUseId: string;
  /** カードを据え置くために、答えた質問そのものを持つ。 */
  question: PendingQuestionItem;
  optionIndex: number;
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
 * もう一度送れる送信か。画面を読めない・別の質問が出ていて何も送っていないと確かな失敗（503）だけが対象。ほかの失敗（質問が閉じた・画面が違った・
 * 通信の失敗で送れたか分からない）は、再送すると数字が次の入力欄へ混入しうるので再送させない。
 */
export function canRetryAnswer(submission: AnswerSubmission): boolean {
  return submission.phase === 'failed' && (submission.reason === 'screenUnreadable' || submission.reason === 'screenMismatch');
}

export interface AnswerRequest {
  question: PendingQuestionItem;
  toolUseId: string;
  optionIndex: number;
  entryCount: number;
}

interface AnswerSubmissionApi {
  /** この窓・ペインの送信。無ければ null。 */
  submission: AnswerSubmission | null;
  /** 回答を送る。送信中・送信済みの間は何もしない（二重送信しない）。送れなかったと確かな失敗（canRetryAnswer）のあとだけ、もう一度送れる。 */
  submit: (request: AnswerRequest) => void;
  /** 別の会話に切り替わったとき、前の会話の送信を捨てる。 */
  reset: () => void;
}

function failureOf(status: number, body: { ok: true } | TranscriptErrorResponse): AnswerFailure {
  const error = isErrorResponse(body) ? body.error : undefined;
  if (status === 409 && error === 'question_screen_gone') return 'screenGone';
  if (status === 503 && error === 'question_screen_unreadable') return 'screenUnreadable';
  if (status === 503 && error === 'question_screen_mismatch') return 'screenMismatch';
  return status === 409 ? 'stale' : 'request';
}

/**
 * AskUserQuestion への回答の送信を、カードの外（ConversationView）で持つ。サーバーは回答を受け付けた時点で質問を閉じるため、
 * 応答より先に定期の読み直しが「質問は無くなった」と返すことがあり、カードがアンマウントされても、送ったこと・
 * 選んだ答え・確認の期限が消えてはならない（作り直されたカードが初めの状態に戻り、もう一度選べてしまう）。
 * 確認の期限は、送信が受理された時点から ANSWER_CONFIRM_TIMEOUT_MS。
 */
export function useAnswerSubmission(windowId: number, paneId: string): AnswerSubmissionApi {
  const [stored, setStored] = useState<AnswerSubmission | null>(null);
  const submission = stored !== null && stored.windowId === windowId && stored.paneId === paneId ? stored : null;

  const confirmBy = submission?.phase === 'sent' ? submission.confirmBy : null;
  const sentToolUseId = submission?.toolUseId;
  useEffect(() => {
    if (confirmBy === null) return undefined;
    const timer = setTimeout(() => {
      setStored((current) => (current?.phase === 'sent' && current.toolUseId === sentToolUseId ? { ...current, phase: 'unconfirmed' } : current));
    }, Math.max(0, confirmBy - Date.now()));
    return () => clearTimeout(timer);
  }, [confirmBy, sentToolUseId]);

  const settle = (toolUseId: string, next: (current: AnswerSubmission) => AnswerSubmission): void => {
    setStored((current) => (current?.toolUseId === toolUseId && current.phase === 'sending' ? next(current) : current));
  };

  const submit = (request: AnswerRequest): void => {
    if (submission !== null && submission.toolUseId === request.toolUseId && !canRetryAnswer(submission)) return;
    const base: SubmissionBase = { windowId, paneId, ...request };
    setStored({ ...base, phase: 'sending' });
    void (async () => {
      let failure: AnswerFailure | null;
      try {
        const { status, body } = await apiWithStatus<{ ok: true } | TranscriptErrorResponse>(
          '/transcripts/window-signal',
          { method: 'POST', body: JSON.stringify({ windowId, paneId, action: 'answer', key: String(request.optionIndex + 1), toolUseId: request.toolUseId }) },
        );
        failure = status === 200 && !isErrorResponse(body) ? null : failureOf(status, body);
      } catch {
        failure = 'request';
      }
      settle(request.toolUseId, (current) => (failure === null
        ? { ...current, phase: 'sent', confirmBy: Date.now() + ANSWER_CONFIRM_TIMEOUT_MS }
        : { ...current, phase: 'failed', reason: failure }));
    })();
  };

  // 会話の切り替えで走る effect の依存に入るので、参照を保つ。
  const reset = useCallback(() => setStored(null), []);

  return { submission, submit, reset };
}
