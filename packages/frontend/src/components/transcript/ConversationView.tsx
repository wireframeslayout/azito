import { useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { readConversation, readSubagent } from './readTranscript';
import { hostUnavailableReason } from './hostUnavailable';
import { deriveContextHistory } from './inputHistory';
import { InteractionAnswerCard } from './InteractionAnswerCard';
import { useAnswerSubmission } from './useAnswerSubmission';
import { InteractionPendingBanner } from './InteractionPendingBanner';
import { PendingQuestionTerminalCard } from './PendingQuestionTerminalCard';
import { LiveStatusRow } from './LiveStatusRow';
import WindowStopButton from './WindowStopButton';
import { deriveLiveStatus } from './liveStatus';
import { selectCard, terminalCardQuestions } from './pendingQuestion';
import PromptInputBar from './PromptInputBar';
import type { WindowViewMode } from '../../lib/windowViewMode';
import type { PendingQuestion } from './transcriptTypes';
import type { TranscriptLogHandle } from './TranscriptLog';
import { useTranscriptFeed, type TranscriptSource } from './useTranscriptFeed';
import { terminalCapabilities } from './chatCapabilities';
import ChatSurface from './ChatSurface';
import { useWindowEcho, type WindowEchoController } from './windowEcho';
import { echoProvisional } from './echoProvisional';
import type { WindowSendQueue } from './windowSendQueue';

interface ConversationViewProps {
  windowId: number;
  sessionId: string;
  agentType: string;
  /**
   * 送信先ペイン。resolve-window が解決した固定値（Issue #69 仕様調整3でペイン選択 UI を撤去
   * したため、ユーザーによる変更手段はない — 再解決したい場合はウィンドウ側で対応する）。
   */
  paneId: string;
  /** false の場合、PromptInputBar にフェイルセーフ注記を表示する（送信自体はブロックしない）。 */
  agentDetected: boolean;
  /** PromptInputBar の「/」誘導ヒント（実装C）に渡す。resolve-window 応答由来、agentType 不明時は undefined。 */
  slashCommandsVisibleInLog?: boolean;
  /** SP 端末⇄チャットのミニトグル（PromptInputBar 左端、Issue #69 S8）へ渡す現在値。省略時は
   * トグル自体を出さない（デスクトップ等、WindowChatPanel 経由で渡されない場合）。 */
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
  subagentId?: string;
  onParentChanged?: () => void;
  /** Held by the panel across the pane-only → conversation change; created here when the view stands alone. */
  echo?: WindowEchoController;
  /** The window's sending column; created here when the view stands alone. */
  sendQueue?: WindowSendQueue;
}

export default function ConversationView(props: ConversationViewProps) {
  const owned = useWindowEcho(props.echo ? '' : `${props.windowId}:${props.sessionId}:${props.agentType}:${props.subagentId ?? ''}`);
  return <ConversationViewBody {...props} echo={props.echo ?? owned} />;
}

function ConversationViewBody({ windowId, sessionId, agentType, paneId, agentDetected, slashCommandsVisibleInLog, viewMode, onChangeViewMode, subagentId, onParentChanged, echo, sendQueue }: ConversationViewProps & { echo: WindowEchoController }) {
  const { t } = useTranslation('transcript');
  // Memoized because its identity is the identity of the conversation: a new one reloads it.
  const source = useMemo((): TranscriptSource => {
    return {
      read: <T,>(query: string) => (subagentId
        ? readSubagent<T>(`/transcripts/windows/${windowId}/subagents/${encodeURIComponent(subagentId)}/entries?sessionId=${encodeURIComponent(sessionId)}&${query}`)
        : readConversation<T>(`/transcripts/${encodeURIComponent(agentType)}/${encodeURIComponent(sessionId)}?windowId=${windowId}&${query}`)),
      // 409 は、このサブエージェントがもう親の会話のものではないとき。
      onConflict: subagentId ? onParentChanged : undefined,
    };
  }, [windowId, agentType, sessionId, subagentId, onParentChanged]);

  const logRef = useRef<TranscriptLogHandle>(null);
  // 回答の送信の経過（送った質問・選んだ答え・確認の期限）。サーバー側の pending は回答を受け付けた時点で閉じるので、
  // 送信の応答より先にポーリングが「質問は無くなった」と返すことがある — カードの中に持つと、そのアンマウントで
  // 消えて、作り直されたカードがもう一度選べる状態に戻る。送信を始めた時点からここで持つ。
  const setQuestionRef = useRef<(question: PendingQuestion) => void>(() => {});
  const { submission, submit: submitAnswer, reset: resetSubmission } = useAnswerSubmission(windowId, paneId, (question) => setQuestionRef.current(question));
  const feed = useTranscriptFeed(source, logRef, resetSubmission);
  setQuestionRef.current = feed.setPendingQuestion;
  const { entries, loading, notFound, error, pendingInteraction, pendingQuestion, pendingContentIssue, recordedEntries } = feed;
  // assistant 見出しラベル: サーバー側 IAgentProvider の displayName と重複定義しないよう、
  // フロント側では agentType.toUpperCase() のみで十分（claude→CLAUDE, codex→CODEX）。
  const agentLabel = agentType.toUpperCase();

  // 記録に入った発言と、送信した仮の発言を照らし合わせる。記録の側が出たら、そちらだけを出す。
  // 仮の発言は親の会話への送信なので、サブエージェントの会話には出さず、その記録とも照合しない。
  useLayoutEffect(() => {
    if (subagentId) return;
    echo.reconcile(recordedEntries());
  }, [entries, recordedEntries, echo, subagentId]);
  const provisional = useMemo(
    () => (subagentId ? [] : echo.echoes.map((item) => echoProvisional(item, sessionId, echo.dismiss))),
    [echo, sessionId, subagentId],
  );
  const echoTarget = useMemo(
    () => ({ controller: echo, knownKeys: feed.knownKeys, readNow: feed.readNow }),
    [echo, feed.knownKeys, feed.readNow],
  );

  // ライブ状態インジケータ（C1）: kind/toolName の算出のみ行う。経過秒の1秒毎更新と90秒経過での
  // 非表示化は LiveStatusRow 側の責務（親の再レンダーを entries 更新時のみに抑えるため）。
  // 履歴（Issue #69 仕様調整4）: ↑↓/🕘 履歴の主ソースは会話トランスクリプトの user 発話。
  // entries が更新されるたびに再計算する（新しい発話をすぐ履歴に反映するため）。
  const contextHistory = useMemo(() => deriveContextHistory(entries), [entries]);

  // 回答カードに出す質問。オープン中の質問（サーバーが答えられると判定した形）を優先し、無ければ
  // 送信直後の余韻ぶんを出す。答えられない形の質問は内容を出して端末へ誘導し（terminalQuestion）、
  // 内容が無く pendingInteraction だけが立っている場合は、理由つきのバナーへ倒す。
  // 送ったあとは、会話の記録に新しいエントリが 1 件でも届くまで（端末が進んだ証拠が出るまで）、送信後の姿でカードを据え置く
  // （質問が閉じても失敗の理由も読めるようにするため。再送できる失敗の据え置きは、いまの質問が端末への誘導なら出さない）。
  const { card: cardQuestion, terminalQuestion } = selectCard(pendingQuestion, pendingInteraction, submission, entries.length);

  const hostUnavailable = hostUnavailableReason(error ?? undefined);

  const liveStatus = deriveLiveStatus(entries, Date.now());
  const hasLiveStatus = liveStatus !== null;
  const lastEntryTimestamp = liveStatus && entries.length > 0 ? entries[entries.length - 1].timestamp : null;
  const openTerminal = onChangeViewMode && terminalCapabilities.handoff === null ? () => onChangeViewMode('terminal') : undefined;

  return (
    <ChatSurface
      log={{
        ref: logRef,
        entries,
        loading,
        notFound,
        error,
        errorDescription: hostUnavailable ? `${t(`windowChat.notFound.${hostUnavailable}`)} ${t(`windowChat.hostUnavailableDescription.${hostUnavailable}`)}` : null,
        onRetry: feed.retry,
        older: feed.older,
        agentLabel,
        provisional,
        followFooter: [hasLiveStatus, pendingInteraction],
        footer: (
          <>
            {!subagentId && liveStatus && lastEntryTimestamp && (
              <LiveStatusRow
                status={liveStatus}
                lastTimestamp={lastEntryTimestamp}
                stop={<WindowStopButton windowId={windowId} paneId={paneId} />}
              />
            )}
            {/* 端末の画面から読み取ったピッカーがあって、チャットから答えられる形なら回答カード（複数の質問・複数選択はまとめて答える）、答えられない形
                （プレビューつき・画面を読めないなど）は内容を出して端末へ誘導するカード、質問の内容も画面も無いときは
                理由つきのバナー。key に質問の鍵と画面の指紋を入れて、質問が差し替わったとき・端末の表示が変わったときは
                選択と送信後の表示を持ち越さずカードを作り直す（同じ質問・同じ表示の間は据え置き、内部の選択を保つ）。 */}
            {!subagentId && cardQuestion !== null ? (
              <InteractionAnswerCard
                key={`${cardQuestion.questionKey}:${cardQuestion.fingerprint ?? 'set'}`}
                questions={cardQuestion.questions}
                fingerprint={cardQuestion.fingerprint}
                submission={submission !== null && submission.questionKey === cardQuestion.questionKey ? submission : null}
                onSubmit={(choices) => submitAnswer({ questions: cardQuestion.questions, questionKey: cardQuestion.questionKey, toolUseId: cardQuestion.toolUseId, fingerprint: cardQuestion.fingerprint, choices, entryCount: entries.length })}
                onOpenTerminal={openTerminal}
              />
            ) : !subagentId && terminalQuestion !== null ? (
              <PendingQuestionTerminalCard
                key={terminalQuestion.openedAt}
                questions={terminalCardQuestions(terminalQuestion)}
                reason={terminalQuestion.terminalOnlyReason}
                onOpenTerminal={openTerminal}
              />
            ) : !subagentId && pendingInteraction ? (
              <InteractionPendingBanner onChangeViewMode={onChangeViewMode} issue={pendingContentIssue ?? undefined} />
            ) : null}
          </>
        ),
      }}
      composer={(subagentId || (!loading && !notFound)) ? (
        <PromptInputBar
          readOnlyReason={subagentId ? t('subagents.readOnly') : undefined}
          windowId={windowId}
          paneId={paneId}
          draftKey={sessionId}
          agentDetected={agentDetected}
          slashCommandsVisibleInLog={slashCommandsVisibleInLog}
          agentType={agentType}
          contextHistory={contextHistory}
          onSent={() => requestAnimationFrame(() => logRef.current?.scrollToBottom('smooth'))}
          viewMode={viewMode}
          onChangeViewMode={onChangeViewMode}
          windowEcho={echoTarget}
          sendQueue={sendQueue}
        />
      ) : undefined}
    />
  );
}
