import { useCallback, useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { readConversation } from './readTranscript';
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
import { windowDraftKey } from './composerDraftStore';
import type { WindowViewMode } from '../../lib/windowViewMode';
import type { PendingQuestion } from './transcriptTypes';
import type { TranscriptLogHandle } from './TranscriptLog';
import { useTranscriptFeed, type TranscriptSource } from './useTranscriptFeed';
import { useWindowEchoes } from './useWindowEchoes';
import { terminalCapabilities } from './chatCapabilities';
import ChatSurface from './ChatSurface';
import { MediaScopeContext } from './mediaScope';
import { placeMessages } from '../messages/inline/placeMessages';
import { useInlineMessages } from '../messages/inline/useInlineMessages';

interface ConversationViewProps {
  windowId: number;
  serverName: string;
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
  /** A subagent's conversation shown over this one, which waits under it without being read. */
  cover?: ReactNode;
  /** Whether the containing tab is drawn; omitted callers keep the existing behavior. */
  isVisible?: boolean;
}

export default function ConversationView({ windowId, serverName, sessionId, agentType, paneId, agentDetected, slashCommandsVisibleInLog, viewMode, onChangeViewMode, cover, isVisible = true }: ConversationViewProps) {
  const { t } = useTranslation('transcript');
  // Memoized because its identity is the identity of the conversation: a new one reloads it.
  const source = useMemo((): TranscriptSource => ({
    read: <T,>(query: string) => readConversation<T>(`/transcripts/${encodeURIComponent(agentType)}/${encodeURIComponent(sessionId)}?windowId=${windowId}&${query}`),
  }), [windowId, agentType, sessionId]);

  const logRef = useRef<TranscriptLogHandle>(null);
  // 回答の送信の経過（送った質問・選んだ答え・確認の期限）。サーバー側の pending は回答を受け付けた時点で閉じるので、
  // 送信の応答より先にポーリングが「質問は無くなった」と返すことがある — カードの中に持つと、そのアンマウントで
  // 消えて、作り直されたカードがもう一度選べる状態に戻る。送信を始めた時点からここで持つ。
  const setQuestionRef = useRef<(question: PendingQuestion) => void>(() => {});
  const { submission, submit: submitAnswer, reset: resetSubmission } = useAnswerSubmission(windowId, paneId, (question) => setQuestionRef.current(question));
  const resetEchoesRef = useRef<() => void>(() => {});
  const resetConversation = useCallback(() => {
    resetSubmission();
    resetEchoesRef.current();
  }, [resetSubmission]);
  const feed = useTranscriptFeed(source, logRef, resetConversation, Boolean(cover) || !isVisible);
  setQuestionRef.current = feed.setPendingQuestion;
  const { entries, prepended, loading, notFound, error, pendingInteraction, pendingQuestion, pendingContentIssue, readNow } = feed;
  const echoes = useWindowEchoes({
    entries,
    prepended,
    conversationKey: `${windowId}:${agentType}:${sessionId}`,
    readNow,
  });
  resetEchoesRef.current = echoes.reset;
  // assistant 見出しラベル: サーバー側 IAgentProvider の displayName と重複定義しないよう、
  // フロント側では agentType.toUpperCase() のみで十分（claude→CLAUDE, codex→CODEX）。
  const agentLabel = agentType.toUpperCase();

  // ライブ状態インジケータ（C1）: kind/toolName の算出のみ行う。経過秒の1秒毎更新と90秒経過での
  // 非表示化は LiveStatusRow 側の責務（親の再レンダーを entries 更新時のみに抑えるため）。
  // 履歴（Issue #69 仕様調整4）: ↑↓/🕘 履歴の主ソースは会話トランスクリプトの user 発話。
  // entries が更新されるたびに再計算する（新しい発話をすぐ履歴に反映するため）。
  // The log and the history show messages between conversations as rows; everything else counts the record as it is.
  const messages = useInlineMessages(windowId, entries, { paused: Boolean(cover) });
  const shownEntries = useMemo(() => placeMessages(entries, messages, { closed: false }), [entries, messages]);
  const contextHistory = useMemo(() => deriveContextHistory(shownEntries), [shownEntries]);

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

  const mediaScope = useMemo(() => ({ scope: 'window' as const, id: windowId }), [windowId]);

  return (
    <MediaScopeContext value={mediaScope}>
      <ChatSurface
        conversationKey={`window:${windowId}:${agentType}:${sessionId}`}
        isVisible={isVisible}
        log={{
          ref: logRef,
          mediaUnsupported: feed.mediaUnsupported,
          entries: shownEntries,
          provisional: echoes.provisional,
          mediaMatches: echoes.mediaMatches,
          loading,
          notFound,
          error,
          errorDescription: hostUnavailable ? `${t(`windowChat.notFound.${hostUnavailable}`)} ${t(`windowChat.hostUnavailableDescription.${hostUnavailable}`)}` : null,
          onRetry: feed.retry,
          older: feed.older,
          agentLabel,
          followFooter: [hasLiveStatus, pendingInteraction],
          footer: (
            <>
              {liveStatus && lastEntryTimestamp && (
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
              {cardQuestion !== null ? (
                <InteractionAnswerCard
                  key={`${cardQuestion.questionKey}:${cardQuestion.fingerprint ?? 'set'}`}
                  questions={cardQuestion.questions}
                  fingerprint={cardQuestion.fingerprint}
                  submission={submission !== null && submission.questionKey === cardQuestion.questionKey ? submission : null}
                  onSubmit={(choices) => submitAnswer({ questions: cardQuestion.questions, questionKey: cardQuestion.questionKey, toolUseId: cardQuestion.toolUseId, fingerprint: cardQuestion.fingerprint, choices, entryCount: entries.length })}
                  onOpenTerminal={openTerminal}
                />
              ) : terminalQuestion !== null ? (
                <PendingQuestionTerminalCard
                  key={terminalQuestion.openedAt}
                  questions={terminalCardQuestions(terminalQuestion)}
                  reason={terminalQuestion.terminalOnlyReason}
                  onOpenTerminal={openTerminal}
                />
              ) : pendingInteraction ? (
                <InteractionPendingBanner onChangeViewMode={onChangeViewMode} issue={pendingContentIssue ?? undefined} />
              ) : null}
            </>
          ),
        }}
        cover={cover}
        composer={!loading && !notFound ? (
          <PromptInputBar
            windowId={windowId}
            serverName={serverName}
            paneId={paneId}
            draftKey={windowDraftKey(windowId)}
            agentDetected={agentDetected}
            slashCommandsVisibleInLog={slashCommandsVisibleInLog}
            agentType={agentType}
            contextHistory={contextHistory}
            recordOffset={echoes.recordOffset}
            onAccepted={echoes.onAccepted}
            onSent={() => requestAnimationFrame(() => logRef.current?.scrollToBottom('smooth'))}
            viewMode={viewMode}
            onChangeViewMode={onChangeViewMode}
          />
        ) : undefined}
      />
    </MediaScopeContext>
  );
}
