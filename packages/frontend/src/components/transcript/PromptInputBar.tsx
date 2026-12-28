import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { apiWithStatus } from '../../api/client';
import { Icon } from '../ui/Icon';
import { FilePickButton } from '../ui/FilePickButton';
import { Spinner } from '../ui/Spinner';
import { TerminalChatToggle } from '../ui/TerminalChatToggle';
import type { WindowViewMode } from '../../lib/windowViewMode';
import { appendToDraft, clearDraft, createDebouncedDraftSaver, loadDraft, subscribeToDraftAppends } from './transcriptDrafts';
import { loadHistory, pushHistory } from './inputHistory';
import { HistoryPopover } from './HistoryPopover';
import { StyleSwitcher } from './StyleSwitcher';
import { useTranscriptStyle } from './transcriptStyle';
import { isErrorResponse } from './transcriptFormat';
import type { TranscriptErrorResponse, VisibleInput } from './transcriptTypes';
import { InputBlockedNotice } from './InputBlockedNotice';
import { CommandPalette, type CommandPaletteStage } from './CommandPalette';
import { AttachmentStatus } from './AttachmentStatus';
import { useChatCommands } from './useChatCommands';
import { useFileDropTarget } from '../../hooks/useFileDropTarget';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useWindowAttachments } from '../../hooks/useWindowAttachments';
import { appendPaths, insertAtSelection } from '../../lib/windowAttachment';
import { extractCommandQuery, filterChatCommands, expandCommandOutput, textCommandInsertion, type ChatCommand } from './chatCommands';
import { isImeKey } from '../../lib/ime';

const TEXTAREA_MIN_HEIGHT = 38;
const TEXTAREA_MAX_HEIGHT = 120;
const DRAFT_SAVE_DEBOUNCE_MS = 300;
const RESTORED_HINT_MS = 1500;

/** A send refused over text in the agent's input: what was to be sent, where from, and what was seen there. */
interface BlockedSend {
  value: string;
  draft: string;
  paneId: string;
  draftKey: string;
  input: VisibleInput;
  changed: boolean;
  /** False when the bar's text changed during the send: only the reason is shown, the message has to be sent again. */
  canSendAnyway: boolean;
}

interface PromptInputBarProps {
  readOnlyReason?: string;
  windowId: number;
  /** 送信先ペイン。resolve-window が固定で解決した値（ユーザー選択なし、Issue #69 仕様調整3で
   * ペインセレクトを撤去した）。 */
  paneId: string;
  /** 下書き・入力履歴の永続化キー。セッション確立後は sessionId、未確立の会話開始前は
   * `window-${windowId}` のような呼び出し側で用意した安定キーを渡す。 */
  draftKey: string;
  /** false の場合、このウィンドウでエージェントが起動していないかもしれないという注記を出す
   * （フェイルセーフ。送信自体はブロックしない）。 */
  agentDetected: boolean;
  /**
   * このウィンドウのエージェントがローカルスラッシュコマンドをセッションログへ記録するか
   * （resolve-window 応答由来、Issue #338 followup 実装C）。false のとき、入力が「/」で始まる間
   * ターミナルモードでの実行を促すヒント行を表示する（送信はブロックしない）。agentType が
   * 未解決で判定できない場合は undefined — ヒントは出さない（true と同様に扱う）。
   */
  slashCommandsVisibleInLog?: boolean;
  /**
   * 設定駆動コマンドパレット（Issue #338 フェーズC）向けの workerType。判明している場合のみ
   * GET /api/chat-commands を1回取得しパレット候補にする。未解決（pane-only 経路等）では
   * undefined — パレットは出さないが送信機能自体は損なわれない。
   */
  agentType?: string;
  /**
   * ↑↓・🕘 履歴の主ソース（Issue #69 仕様調整4）: 会話トランスクリプトの user 発話（新しい順）。
   * これが0件の場合（セッション未確立の pane-only モード等でトランスクリプトを取得できない場合）
   * のみ、localStorage のローカル送信履歴（inputHistory.ts）にフォールバックする。
   */
  contextHistory: string[];
  /** 送信成功直後に呼ばれる(最下部へスクロールするため)。新着メッセージ自体はポーリングで反映される。 */
  onSent: () => void;
  /** SP 端末⇄チャットのミニトグル（Issue #69 S8）。TerminalContainer/WindowChatPanel/
   * ConversationView 経由で渡された場合のみバー左端に描画する（省略時はトグル自体を出さない
   * — デスクトップ、あるいは呼び出し元が viewMode を管理していない経路）。 */
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
}

/**
 * 会話ビュー下部の固定入力バー。resolve-window が固定したペインへプロンプトを送信する
 * （Issue #69 仕様調整3: ペイン選択 UI を撤去し、常に window-input API 経由で送る）。
 * 送信内容自体は既存の JSONL ポーリングで会話に反映される（オプティミスティック表示はしない）。
 * textarea＋履歴🕘＋送信↑ の1行構成（SP実機の高さ節約のため）。
 */
export default function PromptInputBar({ readOnlyReason, windowId, paneId, draftKey, agentDetected, slashCommandsVisibleInLog, agentType, contextHistory, onSent, viewMode, onChangeViewMode }: PromptInputBarProps) {
  const { t } = useTranslation('transcript');
  const [style, setStyle] = useTranscriptStyle();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [text, setText] = useState('');
  const [historyIndex, setHistoryIndex] = useState(-1); // -1 = 履歴を辿っていない
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<BlockedSend | null>(null);
  const focusAfterSendRef = useRef(false);
  const [showRestoredHint, setShowRestoredHint] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const draftSaverRef = useRef(createDebouncedDraftSaver(DRAFT_SAVE_DEBOUNCE_MS));

  // ─── ファイル添付: ホストの利用者のホーム（~/.azito/attachments）へ置き、その絶対パスをカーソル位置へ差し込む ───
  const isMobile = useIsMobile();
  // 送信中に終わったアップロードのパスは、送信の結果が出るまで取っておく（成功で入力欄ごと消されるのを避ける）。
  const sendingRef = useRef(false);
  const queuedPathsRef = useRef<{ draftKey: string; path: string }[]>([]);
  // アップロードを始めた時点の会話（draftKey）と、いまの会話・マウント状態を比べるための最新値。
  const currentDraftKeyRef = useRef(draftKey);
  const mountedRef = useRef(true);
  useEffect(() => {
    currentDraftKeyRef.current = draftKey;
  }, [draftKey]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // 入力欄が作り直された（アンマウントして再マウント）あとに、古い入力欄で始めたアップロードが終わると、パスは appendToDraft で
  // この会話の下書きへ足される。マウント中のこの入力欄へはその通知で届く（送信中なら結果が出るまで取っておく）。
  useEffect(() => subscribeToDraftAppends(draftKey, (paths) => {
    if (sendingRef.current) {
      for (const path of paths) queuedPathsRef.current.push({ draftKey, path });
      return;
    }
    setText((cur) => appendPaths(cur, paths));
    setHistoryIndex(-1);
  }), [draftKey]);

  // この関数はアップロードを始めた描画のもの（draftKey はそのときの会話）。終わるまでに状況が変わっても、そのまま呼ばれる。
  const insertAttachedPath = (path: string) => {
    if (!mountedRef.current || currentDraftKeyRef.current !== draftKey) {
      appendToDraft(draftKey, [path]);
      return;
    }
    if (sendingRef.current) {
      queuedPathsRef.current.push({ draftKey, path });
      return;
    }
    const el = textareaRef.current;
    if (!el) {
      appendToDraft(draftKey, [path]);
      return;
    }
    const inserted = insertAtSelection(el.value, el.selectionStart, el.selectionEnd, path);
    // 同期で反映する: 続けて届く次のファイルのパスが、更新前の入力値へ差し込まれないようにする。
    flushSync(() => {
      setText(inserted.text);
      setHistoryIndex(-1);
    });
    el.focus();
    el.setSelectionRange(inserted.caret, inserted.caret);
  };
  const attachments = useWindowAttachments({ windowId, onStored: insertAttachedPath });
  // スマホではドロップを無効にする（ボタンと貼り付けのみ）。FileDropZone 側も mobile では何もしない。
  const dropTarget = useFileDropTarget({ enabled: !isMobile && !readOnlyReason, onFiles: (files) => { void attachments.attach(files); } });
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return; // テキストの貼り付けは既定の動きのまま
    e.preventDefault();
    void attachments.attach(files);
  };

  // ─── 設定駆動コマンドパレット（Issue #338 フェーズC）───
  const availableCommands = useChatCommands(agentType);
  const [activeCommand, setActiveCommand] = useState<ChatCommand | null>(null); // select型: 第2段（options）へ進んだコマンド
  const [paletteDismissed, setPaletteDismissed] = useState(false); // Esc/外側タップで閉じた状態（同じクエリの間は再表示しない）
  const [highlightIndex, setHighlightIndex] = useState(0);

  const commandQuery = extractCommandQuery(text);
  const paletteCommands = commandQuery !== null ? filterChatCommands(availableCommands, commandQuery) : [];
  const paletteStage: CommandPaletteStage | 'closed' =
    commandQuery === null ? 'closed'
    : activeCommand ? 'options'
    : paletteDismissed || paletteCommands.length === 0 ? 'closed'
    : 'commands';

  const dismissPalette = useCallback(() => {
    if (activeCommand) {
      // options 段からは1段階戻る（コマンド一覧へ）。
      setActiveCommand(null);
      setHighlightIndex(0);
    } else {
      setPaletteDismissed(true);
    }
  }, [activeCommand]);

  const selectCommand = useCallback((command: ChatCommand) => {
    if (command.type === 'select') {
      setActiveCommand(command);
      setHighlightIndex(0);
      return;
    }
    setText(textCommandInsertion(command));
    setHistoryIndex(-1);
    textareaRef.current?.focus();
  }, []);

  // セッション切り替え時は前セッションの送信エラー表示を持ち越さない。パレットの開閉状態も引き継がない。
  useEffect(() => {
    setSendError(null);
    setActiveCommand(null);
    setPaletteDismissed(false);
    setHighlightIndex(0);
  }, [draftKey]);

  // セッション切り替え時に下書きを復元する（F2）。復元があった場合のみ短時間ヒントを出す。
  // 直前のセッションでタイマーが残っていてもここで必ず setShowRestoredHint を再設定するため、
  // 「復元」表示が次のセッションに残留することはない（クリーンアップでタイマーは毎回破棄される）。
  useEffect(() => {
    const draft = loadDraft(draftKey);
    setText(draft);
    setHistoryIndex(-1);
    setShowRestoredHint(draft !== '');
    if (draft !== '') {
      const timer = setTimeout(() => setShowRestoredHint(false), RESTORED_HINT_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [draftKey]);

  // 入力変更を300msデバウンスして下書き保存する（F2）。
  useEffect(() => {
    draftSaverRef.current.schedule(draftKey, text);
  }, [draftKey, text]);

  // アンマウント時・セッション切り替え時は、保留中の保存を cancel せず flush する
  // （300ms未満での離脱・切り替えによる最新下書きの取りこぼしを防ぐ）。
  useEffect(() => {
    const saver = draftSaverRef.current;
    return () => {
      saver.flush();
    };
  }, [draftKey]);

  // テキスト内容に応じて textarea の高さを追従させる（ユーザー入力・履歴挿入・送信後クリアの全経路）。
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT) + 'px';
  }, [text]);

  // 「それでも送信」のボタンは結果で消えることがあるので、入力欄が使えるようになったところでフォーカスを戻す。
  useEffect(() => {
    if (sending || !focusAfterSendRef.current) return;
    focusAfterSendRef.current = false;
    textareaRef.current?.focus();
  }, [sending]);

  // 送信中に届いたパスを、送信の結果が出たところで入力欄へ渡す。成功なら送った文は消えているので空の入力欄へ、失敗なら残っている文の末尾へ。
  // 送信中に会話が切り替わっていた分は、始めた会話の下書きへ入れる。
  const releaseQueuedPaths = useCallback((sent: boolean) => {
    const queued = queuedPathsRef.current.splice(0);
    if (queued.length === 0) return;
    const here = queued.filter((q) => q.draftKey === currentDraftKeyRef.current).map((q) => q.path);
    for (const key of new Set(queued.filter((q) => q.draftKey !== currentDraftKeyRef.current).map((q) => q.draftKey))) {
      appendToDraft(key, queued.filter((q) => q.draftKey === key).map((q) => q.path));
    }
    if (here.length === 0 || !mountedRef.current) {
      if (here.length > 0) appendToDraft(currentDraftKeyRef.current, here);
      return;
    }
    setText((cur) => appendPaths(sent ? '' : cur, here));
    setHistoryIndex(-1);
  }, []);

  // value を明示指定できる送信本体（コマンドパレットの option 選択時は textarea の内容ではなく
  // 展開済みの output テキストを直接送るため、text state 経由にしない）。
  // overInput は「それでも送信」だけが渡す: 利用者が見たエージェントの入力欄の指紋。
  const sendText = useCallback(async (value: string, overInput: string | null) => {
    const trimmed = value.trim();
    if (!trimmed || sending || readOnlyReason) return;

    setSending(true);
    sendingRef.current = true;
    setSendError(null);
    if (overInput === null) setBlocked(null);
    let sent = false;
    try {
      const { status, body } = await apiWithStatus<{ ok: true } | TranscriptErrorResponse>(
        '/transcripts/window-input',
        { method: 'POST', body: JSON.stringify({ windowId, paneId, text: trimmed, ...(overInput === null ? {} : { overInput }) }) },
      );
      if (status === 409 && isErrorResponse(body) && body.code === 'input_not_empty' && body.input) {
        // 送信中に終わった添付のパスは、このあと入力欄の末尾へ足される。
        const latePaths = queuedPathsRef.current.filter((q) => q.draftKey === draftKey).map((q) => q.path);
        setBlocked({
          value: trimmed, draft: appendPaths(text, latePaths), paneId, draftKey, input: body.input,
          changed: overInput !== null, canSendAnyway: latePaths.length === 0,
        });
        return;
      }
      setBlocked(null);
      if (status !== 200 || isErrorResponse(body)) {
        setSendError(isErrorResponse(body) ? (body.code ? t(`promptBar.reject.${body.code}`, { defaultValue: body.error }) : body.error) : t('promptBar.sendError'));
        return;
      }
      setText('');
      setHistoryIndex(-1);
      clearDraft(draftKey);
      pushHistory(trimmed);
      setActiveCommand(null);
      setPaletteDismissed(false);
      setHighlightIndex(0);
      sent = true;
      onSent();
    } catch (err) {
      setBlocked(null);
      setSendError(err instanceof Error ? err.message : t('promptBar.sendError'));
    } finally {
      sendingRef.current = false;
      setSending(false);
      releaseQueuedPaths(sent);
    }
  }, [sending, readOnlyReason, windowId, paneId, draftKey, text, onSent, releaseQueuedPaths, t]);

  const handleSend = useCallback(() => sendText(text, null), [sendText, text]);

  // 添付のパスは onChange を通らずに入力欄を変えるので、表示するかは描画のたびに比べて決める。
  const shownBlocked = !readOnlyReason && blocked !== null && blocked.draft === text && blocked.paneId === paneId && blocked.draftKey === draftKey
    ? blocked
    : null;
  const sendAnyway = (target: BlockedSend) => {
    focusAfterSendRef.current = true;
    void sendText(target.value, target.input.fingerprint);
  };
  const errorText = sendError ?? (shownBlocked && !shownBlocked.canSendAnyway ? t('promptBar.reject.input_not_empty') : null);

  const selectOption = useCallback((value: string) => {
    if (!activeCommand) return;
    sendText(expandCommandOutput(activeCommand, value), null);
  }, [activeCommand, sendText]);

  // 履歴の優先順位（Issue #69 仕様調整4）: 会話トランスクリプトの user 発話（contextHistory）を
  // 主ソースとし、それが0件のとき（セッション未確立の pane-only モード等）のみ localStorage の
  // ローカル送信履歴にフォールバックする。
  const activeHistory = useCallback(
    () => (contextHistory.length > 0 ? contextHistory : loadHistory()),
    [contextHistory],
  );

  const insertFromHistory = useCallback((value: string) => {
    setText(value);
    setHistoryIndex(-1);
    setHistoryOpen(false);
    textareaRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleSend();
      return;
    }
    // IME変換中の矢印キーは候補選択に使われるため履歴ナビゲーション/パレット操作の対象外とする。
    if (isImeKey(e.nativeEvent)) return;

    // コマンドパレット表示中は ↑↓/Enter/Esc をパレット操作に割り当てる（既存の送信 Enter・履歴
    // ナビゲーションと衝突しないよう、パレットが閉じているときのみ以降の既存ロジックに委譲する）。
    if (paletteStage !== 'closed') {
      const list = paletteStage === 'commands' ? paletteCommands : (activeCommand?.options ?? []);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIndex((i) => Math.min(i + 1, Math.max(list.length - 1, 0)));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const boundedIndex = Math.min(highlightIndex, list.length - 1);
        if (paletteStage === 'commands') {
          const command = paletteCommands[boundedIndex];
          if (command) selectCommand(command);
        } else {
          const option = activeCommand?.options?.[boundedIndex];
          if (option) selectOption(option.value);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissPalette();
        return;
      }
    }

    if (e.key === 'ArrowUp' && (text.length === 0 || historyIndex !== -1)) {
      const history = activeHistory();
      if (history.length === 0) return;
      const nextIndex = Math.min(historyIndex + 1, history.length - 1);
      if (nextIndex === historyIndex) return;
      e.preventDefault();
      setHistoryIndex(nextIndex);
      setText(history[nextIndex]);
      return;
    }
    if (e.key === 'ArrowDown' && historyIndex !== -1) {
      e.preventDefault();
      const nextIndex = historyIndex - 1;
      if (nextIndex < 0) {
        setHistoryIndex(-1);
        setText('');
        return;
      }
      const history = activeHistory();
      setHistoryIndex(nextIndex);
      setText(history[nextIndex] ?? '');
    }
  };

  const canSend = text.trim().length > 0 && !sending && !readOnlyReason;
  // 「/」誘導ヒント（実装C、Issue #338 followup）: 送信はブロックしない非ブロッキング注記。
  // slashCommandsVisibleInLog === false（例: codex）のときのみ、入力が「/」で始まる間だけ表示する。
  // 定義済みコマンドパレットが表示されている間はパレットを優先し、ヒントは出さない
  // （フェーズC: 「定義に一致しない/入力の挙動は従来どおり」＝パレット非表示時のみヒントの出番）。
  const showSlashCommandHint = slashCommandsVisibleInLog === false && text.trimStart().startsWith('/') && paletteStage === 'closed';

  return (
    <div
      style={{
        position: 'relative',
        flexShrink: 0,
        borderTop: '1px solid var(--border)',
        background: 'var(--bg-card)',
        // safe-area は下段の MobileStatusBar が一括確保する（Issue #338 T13）
        padding: '8px 16px',
      }}
      {...dropTarget.handlers}
    >
      {dropTarget.isDragging && (
        <div
          className="raised-surface"
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 'var(--space-2)',
            background: 'var(--accent-a08)',
            border: '2px dashed var(--accent)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--accent)',
            fontSize: 'var(--font-xs)',
            pointerEvents: 'none',
          }}
        >
          <Icon name="attach" size={16} />
          {t('promptBar.attach.dropHint')}
        </div>
      )}
      {/* 設定駆動コマンドパレット（Issue #338 フェーズC）。「/」入力かつ定義済みコマンドに前方一致
          するとき、入力欄上部にポップオーバー表示する（浮遊UIのため --bg-elevated 必須）。 */}
      {!readOnlyReason && paletteStage !== 'closed' && (
        <CommandPalette
          stage={paletteStage}
          commands={paletteCommands}
          activeCommand={activeCommand ?? undefined}
          activeValue={
            paletteStage === 'commands'
              ? paletteCommands[Math.min(highlightIndex, paletteCommands.length - 1)]?.name
              : activeCommand?.options?.[Math.min(highlightIndex, (activeCommand.options?.length ?? 1) - 1)]?.value
          }
          onSelectCommand={selectCommand}
          onSelectOption={selectOption}
          onDismiss={dismissPalette}
        />
      )}

      {/* 復元注記はレイアウト幅に影響させないよう、バー上に絶対配置の1.5秒オーバーレイとして表示する（F2/SP狭幅対策）。 */}
      {!readOnlyReason && showRestoredHint && (
        <div className="raised-surface"
          role="status"
          style={{
            position: 'absolute',
            bottom: '100%',
            right: 16,
            marginBottom: 6,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 10px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-2)',
            fontSize: 'var(--font-2xs)',
            color: 'var(--text-dim)',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
          }}
        >
          <Icon name="edit" size={14} />
          {t('promptBar.draftRestored')}
        </div>
      )}

      {/* SP 端末⇄チャットのミニトグル（Issue #69 S8）— バー左端の独立行。viewMode が渡された
          場合のみ描画する（デスクトップ、あるいは呼び出し元が管理していない経路では出さない）。 */}
      {viewMode !== undefined && onChangeViewMode && (
        <div style={{ marginBottom: 6 }}>
          <TerminalChatToggle value={viewMode} onChange={onChangeViewMode} />
        </div>
      )}

      {/* フェイルセーフ注記（Issue #69 仕様調整3）: pane は解決できているがエージェントらしき
          コマンドが動いていない場合の注意書き。送信自体はブロックしない。 */}
      {!readOnlyReason && !agentDetected && (
        <div
          className="raised-surface"
          role="note"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            marginBottom: 6,
            padding: '6px 10px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--warning-a08)',
            border: '1px solid var(--warning-a35)',
            color: 'var(--warning)',
            fontSize: 'var(--font-2xs)',
            lineHeight: 1.4,
          }}
        >
          <Icon name="warning" size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{t('promptBar.agentNotDetectedWarning')}</span>
        </div>
      )}

      {/* 「/」誘導ヒント（実装C）: セッションログにローカルコマンドが反映されないエージェント
          （現状 codex）向け。既存トークンのみ使用、警告色・左ボーダーは使わない（AI slop 回避）。 */}
      {!readOnlyReason && showSlashCommandHint && (
        <div
          role="note"
          style={{
            marginBottom: 6,
            fontSize: 'var(--font-2xs)',
            color: 'var(--text-dim)',
            lineHeight: 1.4,
          }}
        >
          {t('promptBar.slashCommandHint')}
        </div>
      )}

      {readOnlyReason && <div role="note" style={{ color: 'var(--text-dim)', fontSize: 'var(--font-xs)', marginBottom: 'var(--space-1)' }}>{readOnlyReason}</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <FilePickButton
          label={t('promptBar.attach.label')}
          onFiles={(files) => { void attachments.attach(files); }}
          disabledReason={readOnlyReason}
          busy={attachments.progress.total > 0}
          size={TEXTAREA_MIN_HEIGHT}
        />
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setHistoryIndex(-1);
            // 再入力したらパレットの明示的な閉じ状態・ハイライト位置をリセットする（フィルタ結果が
            // 変わるたびに毎回追従させる。commands 段でのみ意味を持つ操作だが options 段では
            // text をユーザーが編集すること自体が想定外なので副作用は無害）。
            setPaletteDismissed(false);
            setHighlightIndex(0);
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          rows={1}
          disabled={sending || !!readOnlyReason}
          placeholder={t('promptBar.placeholder')}
          aria-label={t('promptBar.placeholder')}
          style={{
            flex: 1,
            minWidth: 0,
            background: 'var(--bg)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)',
            padding: '8px 12px',
            color: 'var(--text)',
            fontSize: 'var(--font-base)',
            fontFamily: 'inherit',
            outline: 'none',
            resize: 'none',
            minHeight: TEXTAREA_MIN_HEIGHT,
            maxHeight: TEXTAREA_MAX_HEIGHT,
          }}
        />

        {/* 🎨 表示スタイル切替（Issue #69 S8）: SP コンテンツヘッダーから撤去し、🕘 履歴の隣へ
            移設。viewMode が渡されている＝チャット表示中（TerminalContainer 経由）のときのみ
            描画する — デスクトップの ConversationView 単体埋め込み等、viewMode 制御がない
            経路では従来どおり TerminalContainer 側のツールバーが担う。 */}
        {viewMode !== undefined && onChangeViewMode && (
          <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
            <StyleSwitcher value={style} onChange={setStyle} compact />
          </div>
        )}

        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            className={historyOpen ? 'raised-surface' : undefined}
            type="button"
            onClick={() => setHistoryOpen((o) => !o)}
            disabled={!!readOnlyReason}
            aria-haspopup="menu"
            aria-expanded={historyOpen}
            aria-label={t('promptBar.history')}
            title={t('promptBar.history')}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 38,
              height: TEXTAREA_MIN_HEIGHT,
              background: historyOpen ? 'var(--bg-hover)' : 'var(--bg)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text-dim)',
              cursor: 'pointer',
            }}
          >
            <Icon name="history" size={16} />
          </button>
          {historyOpen && !readOnlyReason && (
            <HistoryPopover entries={activeHistory()} onSelect={insertFromHistory} onClose={() => setHistoryOpen(false)} />
          )}
        </div>

        <button
          type="button"
          onClick={handleSend}
          disabled={!canSend}
          aria-label={t('promptBar.sendWithShortcut')}
          title={t('promptBar.sendWithShortcut')}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 38,
            height: TEXTAREA_MIN_HEIGHT,
            flexShrink: 0,
            background: canSend ? 'var(--accent)' : 'var(--bg)',
            border: `1px solid ${canSend ? 'var(--accent)' : 'var(--border)'}`,
            borderRadius: 'var(--radius-md)',
            color: canSend ? 'var(--bg-solid)' : 'var(--text-dim)',
            cursor: canSend ? 'pointer' : 'not-allowed',
            opacity: canSend ? 1 : 0.6,
          }}
        >
          {sending ? <Spinner size={14} color={canSend ? 'var(--bg-solid)' : undefined} /> : <Icon name="arrow-up" size={16} />}
        </button>
      </div>

      <AttachmentStatus progress={attachments.progress} failures={attachments.failures} onDismissFailures={attachments.dismissFailures} />

      {shownBlocked?.canSendAnyway && (
        <InputBlockedNotice
          text={shownBlocked.input.text}
          truncated={shownBlocked.input.truncated}
          changed={shownBlocked.changed}
          sending={sending}
          onSendAnyway={() => sendAnyway(shownBlocked)}
        />
      )}

      {errorText && (
        <div role="alert" style={{ marginTop: 6, fontSize: 'var(--font-xs)', color: 'var(--danger)' }}>{errorText}</div>
      )}
    </div>
  );
}
