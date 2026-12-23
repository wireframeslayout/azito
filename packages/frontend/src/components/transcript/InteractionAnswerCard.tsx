import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PendingQuestionCard } from './PendingQuestionCard';
import { OpenTerminalButton } from './OpenTerminalButton';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { canRetryAnswer, type AnswerFailure, type AnswerSubmission } from './useAnswerSubmission';
import type { PendingQuestionItem } from './transcriptTypes';

interface InteractionAnswerCardProps {
  /** チャットから答えられる形と判定済みの質問（判定はサーバーの answerable、answerableCardQuestion() が取り出す）。選択肢の並び順 = 画面の番号順。 */
  questions: PendingQuestionItem[];
  /** 1 問を画面のピッカーで答えるとき、その指紋（`questions` の読み取り元）。送信の経過の選択は、同じ指紋の画面で選んだものだけを引き継ぐ。まとめて答えるときは無い。 */
  fingerprint?: string;
  /**
   * この質問への回答の送信の経過（useAnswerSubmission）。送信を始めてからの状態は呼び出し側が持つので、
   * 質問が閉じてカードが作り直されても、送った答えと確認の期限は消えない。まだ送っていなければ null。
   */
  submission: AnswerSubmission | null;
  /** 質問ごとに選んだ選択肢（0 始まり）を送る。「送信」ボタンの操作でだけ呼ばれる。 */
  onSubmit: (choices: number[][]) => void;
  /** 端末の表示へ切り替える。省略時（切り替えの無い経路）は導線を出さない。 */
  onOpenTerminal?: () => void;
}

const FAILURE_MESSAGE_KEYS: Record<AnswerFailure, string> = {
  stale: 'conversation.pendingQuestion.failedStale',
  screenGone: 'conversation.pendingQuestion.failedScreenGone',
  screenUnreadable: 'conversation.pendingQuestion.failedScreenUnreadable',
  screenChanged: 'conversation.pendingQuestion.failedScreenChanged',
  incomplete: 'conversation.pendingQuestion.failedIncomplete',
  request: 'conversation.pendingQuestion.failedRequest',
};

/**
 * チャット内で答えられる、オープン中の AskUserQuestion カード（Issue #338）。選択肢は選ぶだけで（選び直せる）送らず、
 * 「送信」ボタンでまとめて送る。1 問・単一選択は対応する数字キー 1 発で、複数の質問・複数選択はサーバーが画面を確かめながらキーを順に送って確定する。
 * 選んでいない質問がある間は「送信」は無効で、その理由を見える文で示す。
 *
 * 送ったあとは「送信しました」を示し、一定時間（ANSWER_CONFIRM_TIMEOUT_MS）たってもカードが外れない
 * （= 端末の画面が進んだ証拠が会話の記録に現れない）ときは、成功のままにせず「確認できない」と伝えて
 * 端末へ誘導する。失敗（質問が既に閉じていた、端末が質問の画面でなかった、通信エラーなど）は理由つきで示し、再送は
 * させない（二重に数字を送ると次の入力欄へ混入する）。ただし画面を読めない・端末の表示が変わっていて何も送っていないと確かな失敗だけは、
 * 選び直して再送できる（canRetryAnswer）。表示が変わったときは、呼び出し側がカードを読み直した内容に差し替える（選択は外れる）。「送信」は押したあとも aria-disabled で押せなくするだけで、キーボードの
 * フォーカスを失わない。決着した対話の正典はトランスクリプト側の interaction
 * エントリで、取り込まれた時点でこのカードごと消える。
 */
export function InteractionAnswerCard({ questions, fingerprint, submission, onSubmit, onOpenTerminal }: InteractionAnswerCardProps) {
  const { t } = useTranslation('transcript');
  const [chosen, setChosen] = useState<number[][] | null>(null);
  const hintId = useId();

  const retryable = submission !== null && canRetryAnswer(submission);
  const locked = submission !== null && !retryable;
  // 送信の経過の選択番号は、いま見せているのと同じ指紋の画面で選んだものだけを引き継ぐ。端末の表示が変わった（指紋が違う）あとは、
  // 選択肢の並びが変わっているので前の番号を使わず、選び直させる（選ぶまで送れない）。
  const previousChoice = submission !== null && submission.fingerprint === fingerprint ? submission.choices : null;
  const keepsPreviousChoice = locked || (submission?.phase === 'failed' && submission.reason !== 'screenChanged');
  const selected = (locked ? null : chosen) ?? (keepsPreviousChoice ? previousChoice : null) ?? questions.map(() => []);
  const isComplete = selected.every((chosenOptions) => chosenOptions.length > 0);
  const select = (questionIndex: number, optionIndex: number): void => setChosen(selected.map((options, index) => {
    if (index !== questionIndex) return options;
    if (!questions[index].multiSelect) return [optionIndex];
    return options.includes(optionIndex) ? options.filter((other) => other !== optionIndex) : [...options, optionIndex].sort((a, b) => a - b);
  }));
  const sending = submission?.phase === 'sending';
  const showsSendButton = submission === null || retryable || submission.phase === 'sending' || submission.phase === 'sent';
  const sendBlocked = locked || !isComplete;
  const terminalButton = onOpenTerminal !== undefined ? <OpenTerminalButton onOpen={onOpenTerminal} /> : null;

  return (
    <PendingQuestionCard
      questions={questions}
      choice={{ selected, disabled: locked, onSelect: select }}
      footer={(
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', fontSize: 'var(--font-xs)', lineHeight: 1.5, color: 'var(--text-dim)' }}>
          {showsSendButton && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
              <Button
                type="button"
                variant="primary"
                size="sm"
                aria-disabled={sendBlocked || undefined}
                aria-describedby={submission === null || retryable ? hintId : undefined}
                onClick={() => { if (!sendBlocked) onSubmit(selected); }}
              >
                {sending && <Spinner size={12} color="currentColor" />}
                {t(sending ? 'conversation.pendingQuestion.sending' : locked ? 'conversation.pendingQuestion.sendButtonSent' : 'conversation.pendingQuestion.sendButton')}
              </Button>
              {(submission === null || retryable) && (
                <span id={hintId}>
                  {t(isComplete ? 'conversation.pendingQuestion.pressToSend' : questions.length > 1 ? 'conversation.pendingQuestion.chooseAllToSend' : 'conversation.pendingQuestion.chooseToSend')}
                </span>
              )}
            </div>
          )}
          {(submission === null || retryable) && <span>{t('conversation.pendingQuestion.otherAnswersNote')}</span>}
          {(submission?.phase === 'sending' || submission?.phase === 'sent') && (
            <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
              {submission.phase === 'sent' && <Spinner size={12} color="var(--text-dim)" />}
              {t(submission.phase === 'sent' ? 'conversation.pendingQuestion.sent' : 'conversation.pendingQuestion.sending')}
            </div>
          )}
          {submission?.phase === 'unconfirmed' && (
            <FooterProblem message={t('conversation.pendingQuestion.unconfirmed')} action={terminalButton} />
          )}
          {submission?.phase === 'failed' && (
            <FooterProblem message={t(FAILURE_MESSAGE_KEYS[submission.reason])} action={terminalButton} />
          )}
        </div>
      )}
    />
  );
}

/**
 * 理由つきの問題表示（role="alert"）と、端末へ移る導線。「送信」ボタンはこの表示と入れ替わりで外れるので、フォーカスがそこに
 * あったなら行き場を失う（body に落ちる）。それを防ぐため、現れたときに行き場が無ければ（フォーカスが body にある）表示へ移す。
 * 入力欄など、ほかの場所にフォーカスがあるときは奪わない。
 */
function FooterProblem({ message, action }: { message: string; action: ReactNode }) {
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body) alertRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <div ref={alertRef} tabIndex={-1} role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--font-sm)', overflowWrap: 'anywhere' }}>{message}</div>
      {action}
    </>
  );
}

export default InteractionAnswerCard;
