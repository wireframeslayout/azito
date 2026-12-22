import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiWithStatus } from '../../api/client';
import { PendingQuestionCard } from './PendingQuestionCard';
import { OpenTerminalButton } from './OpenTerminalButton';
import { Spinner } from '../ui/Spinner';
import { isErrorResponse } from './transcriptFormat';
import type { PendingQuestionItem, TranscriptErrorResponse } from './transcriptTypes';

/** 回答を送ってから、端末の画面が進んだ（会話の記録に新しい行が現れてカードが外れる）ことを待つ時間。 */
export const ANSWER_CONFIRM_TIMEOUT_MS = 20_000;

type AnswerState =
  | { phase: 'idle' }
  | { phase: 'sending'; optionIndex: number }
  | { phase: 'sent'; optionIndex: number }
  | { phase: 'unconfirmed'; optionIndex: number }
  | { phase: 'failed'; optionIndex: number; reason: 'stale' | 'request' };

interface InteractionAnswerCardProps {
  windowId: number;
  paneId: string;
  /** チャットから答えられる形と判定済みの質問 1 件（判定はサーバーの answerable、answerableQuestion() が取り出す）。 */
  question: PendingQuestionItem;
  /**
   * いま表示している質問の世代識別子（pendingQuestion.openedAt）。回答リクエストに添えて、
   * サーバー側が「この質問に対する回答か」を検証できるようにする — ポーリング間隔の間に
   * 質問が別のものへ入れ替わっていた場合、数字だけでは無関係な質問を回答してしまうため。
   */
  openedAt: number;
  /**
   * 送信が受理された、または失敗したことを親へ伝える。サーバー側の pending は送信時点で消費される
   * ため、ポーリング応答からは質問が即座に消える — ログに回答済みエントリが現れるまで、親がこの
   * カードを据え置く（結果の表示が消えないようにする）ための合図。
   */
  onSettled: () => void;
  /** 端末の表示へ切り替える。省略時（切り替えの無い経路）は導線を出さない。 */
  onOpenTerminal?: () => void;
}

/**
 * チャット内で答えられる、オープン中の AskUserQuestion カード（Issue #338）。押すと選択肢の並び順に
 * 対応する数字キー（index+1）をペインへ送る — 実ピッカーは数字キー 1 発で確定するため、これが
 * チャットからの最短の回答手段になる。
 *
 * 送ったあとは「送信しました」を示し、一定時間（ANSWER_CONFIRM_TIMEOUT_MS）たってもカードが外れない
 * （= 端末の画面が進んだ証拠が会話の記録に現れない）ときは、成功のままにせず「確認できない」と伝えて
 * 端末へ誘導する。失敗（質問が既に閉じていた 409、通信エラーなど）は理由つきで示し、再送はさせない
 * （サーバー側で質問を消費済みのことがあり、二重に数字を送ると次の入力欄へ混入する）。
 * 決着した対話の正典はトランスクリプト側の interaction エントリで、取り込まれた時点でこのカードごと消える。
 */
export function InteractionAnswerCard({ windowId, paneId, question, openedAt, onSettled, onOpenTerminal }: InteractionAnswerCardProps) {
  const { t } = useTranslation('transcript');
  const [state, setState] = useState<AnswerState>({ phase: 'idle' });

  const sendAnswer = useCallback(async (optionIndex: number) => {
    if (state.phase !== 'idle') return; // 二重タップ（サーバー側も 409 で弾くが、往復を待たせない）
    setState({ phase: 'sending', optionIndex });
    try {
      const { status, body } = await apiWithStatus<{ ok: true } | TranscriptErrorResponse>(
        '/transcripts/window-signal',
        { method: 'POST', body: JSON.stringify({ windowId, paneId, action: 'answer', key: String(optionIndex + 1), openedAt }) },
      );
      if (status === 200 && !isErrorResponse(body)) setState({ phase: 'sent', optionIndex });
      else setState({ phase: 'failed', optionIndex, reason: status === 409 ? 'stale' : 'request' });
    } catch {
      setState({ phase: 'failed', optionIndex, reason: 'request' });
    }
    onSettled();
  }, [state.phase, windowId, paneId, openedAt, onSettled]);

  const sentOptionIndex = state.phase === 'sent' ? state.optionIndex : null;
  useEffect(() => {
    if (sentOptionIndex === null) return undefined;
    const timer = setTimeout(() => setState({ phase: 'unconfirmed', optionIndex: sentOptionIndex }), ANSWER_CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [sentOptionIndex]);

  const terminalButton = onOpenTerminal !== undefined ? <OpenTerminalButton onOpen={onOpenTerminal} /> : null;
  const selectedIndex = state.phase === 'idle' ? null : state.optionIndex;

  return (
    <PendingQuestionCard
      questions={[question]}
      choice={{ selectedIndex, disabled: state.phase !== 'idle', onSelect: (optionIndex) => void sendAnswer(optionIndex) }}
      footer={(
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', fontSize: 'var(--font-xs)', lineHeight: 1.5, color: 'var(--text-dim)' }}>
          {state.phase === 'idle' && (
            <>
              <span>{t('conversation.pendingQuestion.tapToSend')}</span>
              <span>{t('conversation.pendingQuestion.otherAnswersNote')}</span>
            </>
          )}
          {(state.phase === 'sending' || state.phase === 'sent') && (
            <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              <Spinner size={12} color="var(--text-dim)" />
              {t('conversation.pendingQuestion.sent')}
            </div>
          )}
          {state.phase === 'unconfirmed' && (
            <FooterProblem message={t('conversation.pendingQuestion.unconfirmed')} action={terminalButton} />
          )}
          {state.phase === 'failed' && (
            <FooterProblem
              message={t(state.reason === 'stale' ? 'conversation.pendingQuestion.failedStale' : 'conversation.pendingQuestion.failedRequest')}
              action={terminalButton}
            />
          )}
        </div>
      )}
    />
  );
}

/** 理由つきの問題表示（role="alert"）と、端末へ移る導線。 */
function FooterProblem({ message, action }: { message: string; action: ReactNode }) {
  return (
    <>
      <div role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--font-sm)', overflowWrap: 'anywhere' }}>{message}</div>
      {action}
    </>
  );
}

export default InteractionAnswerCard;
