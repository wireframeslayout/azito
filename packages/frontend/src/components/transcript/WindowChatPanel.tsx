import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { Button } from '../ui';
import ChatSurface from './ChatSurface';
import ConversationView from './ConversationView';
import SubagentChat from './SubagentChat';
import PromptInputBar from './PromptInputBar';
import { NO_OLDER_ENTRIES } from './TranscriptLog';
import { useWindowEcho } from './windowEcho';
import { echoProvisional } from './echoProvisional';
import { createWindowSendQueue } from './windowSendQueue';
import { hostUnavailableReason, type HostUnavailableReason } from './hostUnavailable';
import type { ResolveWindowResult, TranscriptErrorResponse, UnresolvedReason } from './transcriptTypes';
import type { WindowViewMode } from '../../lib/windowViewMode';

interface WindowChatPanelProps {
  windowId: number;
  onOpenTerminal: () => void;
  /** SP 端末⇄チャットのミニトグル（PromptInputBar 左端、Issue #69 S8）へ渡す現在値。
   * SP・TaskPanel 配下からのみ渡される（TerminalContainer 参照）。省略時はトグル自体を出さない
   * （デスクトップ、または viewMode が呼び出し元で管理されていない経路）。 */
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
}

type ResolveState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'session'; sessionId: string; agentType: string; paneId: string; agentDetected: boolean; slashCommandsVisibleInLog?: boolean }
  // セッション JSONL がまだ無い（会話履歴が発生する前）が、送信先ペインだけは best-effort で
  // 解決できているケース（Issue #69 仕様調整3）。チャットは開始できる。agentType は resolver が
  // best-effort で判定できていれば含まれる（コマンドパレット、Issue #338 フェーズC codex レビュー
  // Important #2: 最初のプロンプト送信前でも /model 等を使いたいため、判明していれば伝搬する。
  // 不明な場合は undefined のまま — フォールバック値は作らずパレット非表示に倒す）。
  // hostUnavailable: エージェントサーバーに届かない／古い（会話ログだけが読めない）。pane は解決できて
  // いるので入力は続けられ、会話の表示だけが使えない旨を出す。
  | { kind: 'pane-only'; paneId: string; agentType?: string; agentDetected: boolean; slashCommandsVisibleInLog?: boolean; hostUnavailable: HostUnavailableReason | null }
  | { kind: 'unresolved'; reason: UnresolvedReason };

const POST_SEND_POLL_INTERVAL_MS = 3000;
const POST_SEND_POLL_MAX_ATTEMPTS = 10;

/**
 * ワークスペースのウィンドウ表示における「チャット」モード本体（Issue #69 Phase E-2、仕様調整3で
 * セッション未確立でも送信できるよう拡張）。resolve-window API でこのウィンドウが動かしている
 * エージェント会話セッションを自動解決する:
 * - セッションが見つかれば埋め込み ConversationView を表示する。
 * - セッションが見つからなくても pane が best-effort で解決できていれば、空の会話 + 入力バーを
 *   表示してチャットを開始できるようにする（送信は window-input API、セッション不要）。送信後は
 *   セッションが生成されるのを見越して resolve-window を数秒間隔で再試行し、見つかり次第
 *   embedded 表示（ConversationView、以後は既存のポーリング）へ昇格する。
 * - pane すら解決できない場合のみ、従来通りのエラー空状態＋再試行を表示する。
 * 設計確定: 手動セッション選択はサポートしない（選択中ウィンドウ単位の自動解決のみ）。windowId が
 * 切り替わるたびに解決をやり直す。
 */
/** The contract leaves `resolved` and the fields that come with it apart; the hub sends them as `ResolveWindowResult` says. */
const askWindow = (windowId: number) => callApiWithStatus('GET /api/transcripts/resolve-window', { query: { windowId: String(windowId) } })
  .then(({ status, body }) => ({ status, body: body as ResolveWindowResult | TranscriptErrorResponse }));

export default function WindowChatPanel({ windowId, viewMode, onChangeViewMode, onOpenTerminal }: WindowChatPanelProps) {
  const { t } = useTranslation('transcript');
  const [state, setState] = useState<ResolveState>({ kind: 'loading' });
  const [retryTick, setRetryTick] = useState(0);
  // Held here, not in ConversationView: the bubble of a message sent before the conversation is known
  // has to stay across the pane-only → conversation change (where the view is made again).
  const echo = useWindowEcho(`window-${windowId}`);
  // Held here too: the input bar and the conversation are made again when the conversation is found, and the
  // requests already waiting must keep going out one at a time.
  const sendQueue = useMemo(() => createWindowSendQueue(), [windowId]);
  const lastSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (state.kind === 'session') {
      if (lastSessionRef.current !== null && lastSessionRef.current !== state.sessionId) echo.clear();
      lastSessionRef.current = state.sessionId;
    }
  }, [state, echo]);
  useEffect(() => { lastSessionRef.current = null; }, [windowId]);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollAttemptsRef = useRef(0);
  // 世代トークン（Important #2、ConversationView の generationRef パターンを踏襲）: windowId が
  // 切り替わるたびに発行し直す。飛行中の resolve/poll 応答は、応答受信時にこの値が発行時と一致する
  // 場合のみ state を更新する — 不一致なら別ウィンドウへ切替済みとして黙って破棄する。
  const generationRef = useRef(0);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    pollAttemptsRef.current = 0;
  }, []);

  const resolve = useCallback(() => {
    generationRef.current += 1;
    const myGeneration = generationRef.current;
    setState({ kind: 'loading' });
    askWindow(windowId)
      .then(({ status, body }) => {
        if (generationRef.current !== myGeneration) return; // 別ウィンドウへ切替済み: 破棄
        if (status !== 200 || 'error' in body) {
          setState({ kind: 'error' });
          return;
        }
        if (body.resolved) {
          setState({
            kind: 'session',
            sessionId: body.sessionId,
            agentType: body.agentType,
            paneId: body.paneId,
            agentDetected: body.agentDetected,
            slashCommandsVisibleInLog: body.slashCommandsVisibleInLog,
          });
        } else if (body.paneId) {
          setState({ kind: 'pane-only', paneId: body.paneId, agentType: body.agentType, agentDetected: body.agentDetected, slashCommandsVisibleInLog: body.slashCommandsVisibleInLog, hostUnavailable: hostUnavailableReason(body.reason) });
        } else {
          setState({ kind: 'unresolved', reason: body.reason });
        }
      })
      .catch(() => {
        if (generationRef.current === myGeneration) setState({ kind: 'error' });
      });
  }, [windowId]);

  useEffect(() => stopPolling(), [windowId, stopPolling]);
  useEffect(() => resolve(), [resolve, retryTick]);
  useEffect(() => stopPolling, [stopPolling]);

  // 送信直後、セッション JSONL が生成されるのを見越して resolve-window を短い間隔で再試行する。
  // 見つかり次第 embedded 表示へ昇格する。上限回数まで見つからなければ黙って諦める（pane-only の
  // ままチャットは引き続き使える — セッション昇格は表示リッチ化の話であり、送信可否とは無関係）。
  const pollForSession = useCallback(() => {
    stopPolling();
    const myGeneration = generationRef.current;
    const tick = () => {
      pollAttemptsRef.current += 1;
      askWindow(windowId)
        .then(({ status, body }) => {
          if (generationRef.current !== myGeneration) return; // 別ウィンドウへ切替済み: 破棄
          if (status === 200 && !('error' in body) && body.resolved) {
            stopPolling();
            setState({
              kind: 'session',
              sessionId: body.sessionId,
              agentType: body.agentType,
              paneId: body.paneId,
              agentDetected: body.agentDetected,
              slashCommandsVisibleInLog: body.slashCommandsVisibleInLog,
            });
            return;
          }
          if (pollAttemptsRef.current >= POST_SEND_POLL_MAX_ATTEMPTS) {
            stopPolling();
            return;
          }
          pollTimerRef.current = setTimeout(tick, POST_SEND_POLL_INTERVAL_MS);
        })
        .catch(() => {
          if (generationRef.current !== myGeneration) return; // 別ウィンドウへ切替済み: 破棄
          if (pollAttemptsRef.current >= POST_SEND_POLL_MAX_ATTEMPTS) {
            stopPolling();
            return;
          }
          pollTimerRef.current = setTimeout(tick, POST_SEND_POLL_INTERVAL_MS);
        });
    };
    pollTimerRef.current = setTimeout(tick, POST_SEND_POLL_INTERVAL_MS);
  }, [windowId, stopPolling]);

  if (state.kind === 'loading') {
    return (
      <ChatSurface
        log={{
          entries: [],
          loading: true,
          loadingMessage: t('windowChat.loading'),
          notFound: false,
          error: null,
          older: NO_OLDER_ENTRIES,
          agentLabel: '',
        }}
      />
    );
  }

  if (state.kind === 'error' || state.kind === 'unresolved') {
    const reason = state.kind === 'unresolved' ? state.reason : 'error';
    return (
      <ChatSurface
        log={{
          entries: [],
          loading: false,
          notFound: true,
          notFoundTitle: t(`windowChat.notFound.${reason}`),
          notFoundAction: (
            <>
              <Button onClick={() => setRetryTick((n) => n + 1)}>{t('windowChat.retry')}</Button>
              <Button onClick={onOpenTerminal}>{t('windowChat.openTerminal')}</Button>
            </>
          ),
          error: null,
          older: NO_OLDER_ENTRIES,
          agentLabel: '',
        }}
      />
    );
  }

  if (state.kind === 'pane-only') {
    const provisional = echo.echoes.map((item) => echoProvisional(item, `window-${windowId}`, echo.dismiss));
    const unavailable = state.hostUnavailable;
    return (
      <ChatSurface
        log={{
          entries: [],
          loading: false,
          notFound: false,
          error: unavailable,
          errorTitle: unavailable ? t(`windowChat.notFound.${unavailable}`) : undefined,
          errorDescription: unavailable ? t(`windowChat.hostUnavailableDescription.${unavailable}`) : null,
          onRetry: () => setRetryTick((n) => n + 1),
          older: NO_OLDER_ENTRIES,
          agentLabel: state.agentType?.toUpperCase() ?? '',
          provisional,
          emptyTitle: unavailable ? undefined : t('windowChat.empty.title'),
          emptyDescription: unavailable ? undefined : t('windowChat.empty.description'),
        }}
        composer={(
          <PromptInputBar
            windowId={windowId}
            paneId={state.paneId}
            draftKey={`window-${windowId}`}
            agentDetected={state.agentDetected}
            slashCommandsVisibleInLog={state.slashCommandsVisibleInLog}
            agentType={state.agentType}
            contextHistory={[]}
            onSent={pollForSession}
            viewMode={viewMode}
            onChangeViewMode={onChangeViewMode}
            windowEcho={{ controller: echo, knownKeys: () => null }}
            sendQueue={sendQueue}
          />
        )}
      />
    );
  }

  const Chat = state.agentType === 'claude' ? SubagentChat : ConversationView;
  return (
    <Chat
      key={`${windowId}:${state.sessionId}`}
      onParentChanged={resolve}
      windowId={windowId}
      sessionId={state.sessionId}
      agentType={state.agentType}
      paneId={state.paneId}
      agentDetected={state.agentDetected}
      slashCommandsVisibleInLog={state.slashCommandsVisibleInLog}
      viewMode={viewMode}
      onChangeViewMode={onChangeViewMode}
      echo={echo}
      sendQueue={sendQueue}
    />
  );
}
