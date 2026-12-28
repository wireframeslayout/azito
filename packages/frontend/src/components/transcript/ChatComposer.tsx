import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { FilePickButton } from '../ui/FilePickButton';
import { Spinner } from '../ui/Spinner';
import { TerminalChatToggle } from '../ui/TerminalChatToggle';
import type { WindowViewMode } from '../../lib/windowViewMode';
import { appendToDraft, clearDraft, createDebouncedDraftSaver, loadDraft, saveDraft, changeDraft, subscribeToDraftChanges, subscribeToDraftAppends } from './transcriptDrafts';
import { TEXT_SEPARATOR, type Submitted } from '../../lib/chatOutbox';
import { loadHistory, pushHistory } from './inputHistory';
import { HistoryPopover } from './HistoryPopover';
import InputSuggest, { inputSuggestListId, inputSuggestOptionId } from './InputSuggest';
import { useInputCandidates, type InputCandidatesTarget } from './useInputCandidates';
import { useInputSuggest, type ComposerAction } from './useInputSuggest';
import type { TextReplacement } from './suggestWords';
import { AttachmentStatus } from './AttachmentStatus';
import { useFileDropTarget } from '../../hooks/useFileDropTarget';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useAttachments } from '../../hooks/useAttachments';
import { appendPaths, insertAtSelection } from '../../lib/windowAttachment';
import { isImeKey } from '../../lib/ime';

const THREAD_BUTTON_SIZE = 32;
const TEXTAREA_MAX_HEIGHT = 120;
const DRAFT_SAVE_DEBOUNCE_MS = 300;
const RESTORED_HINT_MS = 1500;

export interface ChatComposerProps {
  /** Set: nothing can be typed or sent, and this says why. */
  readOnlyReason?: string;
  /** What can be done about it, on the same line as the reason. */
  readOnlyActions?: ReactNode;
  /** Which conversation the text being written belongs to (drafts and input history). */
  draftKey: string;
  /** AZITO's own operations offered beside the agent's commands. */
  actions?: readonly ComposerAction[];
  /** Sends one message: null when it was taken, otherwise why not (the text then stays). Not used where `submit` is set. */
  send?: (text: string) => Promise<string | null>;
  /**
   * Takes a message off the input at once, to be shown as being sent; the next one can be written and sent meanwhile. Set
   * instead of `send` where the view shows what is on its way.
   */
  submit?: (text: string) => Promise<Submitted>;
  /** Stores an attached file where the agent can read it. */
  upload: (file: File) => Promise<{ path: string }>;
  /** What the suggestions are fetched for: the conversation or the window. */
  inputTarget?: InputCandidatesTarget;
  /** Finds files of the conversation's folder for `@…`. Not set: `@` is ordinary text. */
  searchFiles?: (query: string, signal: AbortSignal) => Promise<string[]>;
  /** With `submit`: why a message that nobody waited for was given back to this input. */
  refusal?: string | null;
  /** Under the input: where this conversation runs and how. */
  footer?: ReactNode;
  /** A caution above the input that does not stop sending. */
  warning?: string;
  /** True where the agent does not write its local commands into the conversation: typing `/` says so. */
  slashCommandsUnseen?: boolean;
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
 * 会話ビュー下部の固定入力バー。送り先は持たない（send / upload を受け取る）。
 * 送信内容自体は会話の記録の読み取りで反映される。記録に現れる前の表示は、`submit` を渡す画面の側が持つ。
 * textarea＋履歴🕘＋送信↑ の1行構成（SP実機の高さ節約のため）。
 */
export default function ChatComposer({ actions, readOnlyReason, readOnlyActions, draftKey, send, submit, refusal, upload, inputTarget, searchFiles, footer, warning, slashCommandsUnseen, contextHistory, onSent, viewMode, onChangeViewMode }: ChatComposerProps) {
  const { t } = useTranslation('transcript');
  const [historyOpen, setHistoryOpen] = useState(false);
  // The draft from the start: a value that is not yet the draft must never be saved over it (StrictMode saves at once).
  const [text, setText] = useState(() => loadDraft(draftKey));
  const [textKey, setTextKey] = useState(draftKey);
  const [caret, setCaret] = useState(0);
  // Another conversation: its draft takes the input before anything is saved under its key.
  if (textKey !== draftKey) {
    setTextKey(draftKey);
    const draft = loadDraft(draftKey);
    setText(draft);
    setCaret(draft.length);
  }
  const [historyIndex, setHistoryIndex] = useState(-1); // -1 = 履歴を辿っていない
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [showRestoredHint, setShowRestoredHint] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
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
    const next = appendPaths(textRef.current, paths);
    textRef.current = next;
    setText(next);
    setCaret(next.length);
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
      textRef.current = inserted.text;
      setText(inserted.text);
      setCaret(inserted.caret);
      setHistoryIndex(-1);
    });
    el.focus();
    el.setSelectionRange(inserted.caret, inserted.caret);
  };
  const attachments = useAttachments({ upload, onStored: insertAttachedPath });
  // スマホではドロップを無効にする（ボタンと貼り付けのみ）。FileDropZone 側も mobile では何もしない。
  const dropTarget = useFileDropTarget({ enabled: !isMobile && !readOnlyReason, onFiles: (files) => { void attachments.attach(files); } });
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return; // テキストの貼り付けは既定の動きのまま
    e.preventDefault();
    void attachments.attach(files);
  };

  // ─── 入力の候補（`/`・`$`・`@`）───
  const inputCandidates = useInputCandidates(inputTarget);

  // セッション切り替え時は前セッションの送信エラー表示を持ち越さない。
  useEffect(() => {
    setSendError(null);
  }, [draftKey]);

  // セッション切り替え時に下書きを復元する（F2）。復元があった場合のみ短時間ヒントを出す。
  // 直前のセッションでタイマーが残っていてもここで必ず setShowRestoredHint を再設定するため、
  // 「復元」表示が次のセッションに残留することはない（クリーンアップでタイマーは毎回破棄される）。
  useEffect(() => {
    const draft = loadDraft(draftKey);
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

  // 再読み込み・タブを閉じる前に、保留中の保存を書き出す。スマホでは pagehide が来ないことがあるので、隠れた時点でも。
  useEffect(() => {
    const saver = draftSaverRef.current;
    const onHidden = () => { if (document.visibilityState === 'hidden') saver.flush(); };
    window.addEventListener('pagehide', saver.flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('pagehide', saver.flush);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, []);

  useEffect(() => subscribeToDraftChanges(draftKey, (change) => {
    const next = change(textRef.current);
    textRef.current = next;
    setText(next);
    setCaret(next.length);
  }), [draftKey]);

  // テキスト内容に応じて textarea の高さを追従させる（ユーザー入力・履歴挿入・送信後クリアの全経路）。
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT) + 'px';
  }, [text]);

  // 送信中に届いたパスを、送信の結果が出たところで入力欄へ渡す。成功なら送った文は消えているので空の入力欄へ、失敗なら残っている文の末尾へ。
  // 送信中に会話が切り替わっていた分は、始めた会話の下書きへ入れる。
  const releaseQueuedPaths = useCallback((sent: boolean, rest = '') => {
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
    const next = appendPaths(sent ? rest : textRef.current, here);
    textRef.current = next;
    setText(next);
    setCaret(next.length);
    setHistoryIndex(-1);
  }, []);

  /** `submit` の送信: 入力欄はすぐ空く（`rest` は送らずに残す分）。送れなかった文は、その後に書いた文の前へ戻す。 */
  const detached = async (value: string, rest: string, take: (text: string) => Promise<Submitted>) => {
    textRef.current = rest;
    setText(rest);
    setCaret(rest.length);
    setHistoryIndex(-1);
    setSendError(null);
    // At once, not when the input is drawn again: a reload right now must not bring the sent text back as a draft.
    draftSaverRef.current.schedule(draftKey, rest);
    draftSaverRef.current.flush();
    const taking = take(value);
    onSent();
    let outcome: Submitted;
    try {
      outcome = await taking;
    } catch (err) {
      outcome = { error: err instanceof Error ? err.message : t('promptBar.sendError'), restore: value };
    }
    if (outcome === null) { pushHistory(value); return; }
    if (outcome === 'returned') return;
    const { error, restore } = outcome;
    // 入力欄がもう無くても（タブを離れた、別の会話になった）、その会話の入力欄か下書きへ戻る。
    changeDraft(draftKey, (current) => (current.trim() ? `${restore}${TEXT_SEPARATOR}${current}` : restore));
    if (mountedRef.current && currentDraftKeyRef.current === draftKey) setSendError(error);
  };

  /** AZITO の操作: claude には送らない。できたら入力欄には `rest` だけが残り、できなければ理由を出して文は残る。 */
  const runAction = (action: ComposerAction, argument: string, rest: string) => {
    const refused = action.run(argument);
    setSendError(refused);
    if (refused !== null) return;
    suggestions.stayClosedFor(rest);
    textRef.current = rest;
    setText(rest);
    setCaret(rest.length);
    setHistoryIndex(-1);
    draftSaverRef.current.schedule(draftKey, rest);
    draftSaverRef.current.flush();
  };

  // value を明示指定できる送信本体（候補の選択肢を選んだときは textarea の内容ではなく
  // 展開済みの送る文を直接送るため、text state 経由にしない）。
  const sendText = useCallback(async (value: string, rest = '') => {
    const trimmed = value.trim();
    if (!trimmed || sending || readOnlyReason) return;
    // By the first word, whatever follows it: that is the operation's own, never a message to the agent.
    const [, word, argument = ''] = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed) ?? [];
    const action = actions?.find((candidate) => candidate.name === word);
    if (action) {
      runAction(action, argument, rest);
      return;
    }
    if (submit) {
      void detached(trimmed, rest, submit);
      return;
    }

    setSending(true);
    sendingRef.current = true;
    setSendError(null);
    let sent = false;
    try {
      const refusal = await send!(trimmed);
      if (refusal !== null) {
        setSendError(refusal);
        return;
      }
      // The input may have moved to another conversation while this was sent: what is written there stays.
      if (currentDraftKeyRef.current === draftKey) {
        textRef.current = rest;
        setText(rest);
        setCaret(rest.length);
        setHistoryIndex(-1);
      }
      if (rest) saveDraft(draftKey, rest);
      else clearDraft(draftKey);
      pushHistory(trimmed);
      sent = true;
      onSent();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : t('promptBar.sendError'));
    } finally {
      sendingRef.current = false;
      setSending(false);
      releaseQueuedPaths(sent, rest);
    }
  }, [sending, readOnlyReason, send, submit, actions, draftKey, onSent, releaseQueuedPaths, t]);

  const handleSend = useCallback(() => sendText(text), [sendText, text]);

  const suggestId = useId();
  const suggestTargetKey = `${inputTarget ? ('sessionId' in inputTarget ? `session:${inputTarget.sessionId}` : `window:${inputTarget.windowId}`) : 'none'}:${draftKey}`;
  const replaceSuggestText = (next: TextReplacement): void => {
    flushSync(() => {
      textRef.current = next.text;
      setText(next.text);
      setCaret(next.caret);
      setHistoryIndex(-1);
    });
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    }
  };
  const suggestions = useInputSuggest({
    text,
    caret,
    targetKey: suggestTargetKey,
    enabled: !readOnlyReason && !sending,
    candidates: inputCandidates.candidates,
    status: inputCandidates.status,
    searchFiles,
    actions,
    onRunAction: runAction,
    onReplaceText: replaceSuggestText,
    onSendOption: (value, rest) => {
      suggestions.stayClosedFor(rest);
      void sendText(value, rest);
    },
    reload: () => { inputCandidates.reload(); textareaRef.current?.focus(); },
  });

  // 履歴の優先順位（Issue #69 仕様調整4）: 会話トランスクリプトの user 発話（contextHistory）を
  // 主ソースとし、それが0件のとき（セッション未確立の pane-only モード等）のみ localStorage の
  // ローカル送信履歴にフォールバックする。
  const activeHistory = useCallback(
    () => (contextHistory.length > 0 ? contextHistory : loadHistory()),
    [contextHistory],
  );

  const insertFromHistory = (value: string) => {
    suggestions.stayClosedFor(value);
    textRef.current = value;
    setText(value);
    setCaret(value.length);
    setHistoryIndex(-1);
    setHistoryOpen(false);
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // IME変換中のキー（確定、矢印での候補選択）は変換の操作: 送信・履歴・パレットの対象外とする。
    if (isImeKey(e.nativeEvent)) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleSend();
      return;
    }

    // 候補が開いているときだけ ↑↓/Enter/Tab/Esc を候補の操作に使う。閉じているときは履歴や既定の動きに任せる。
    if (suggestions.onKeyDown(e)) return;

    if (e.key === 'ArrowUp' && (text.length === 0 || historyIndex !== -1)) {
      const history = activeHistory();
      if (history.length === 0) return;
      const nextIndex = Math.min(historyIndex + 1, history.length - 1);
      if (nextIndex === historyIndex) return;
      e.preventDefault();
      setHistoryIndex(nextIndex);
      const next = history[nextIndex];
      suggestions.stayClosedFor(next);
      textRef.current = next;
      setText(next);
      setCaret(next.length);
      return;
    }
    if (e.key === 'ArrowDown' && historyIndex !== -1) {
      e.preventDefault();
      const nextIndex = historyIndex - 1;
      if (nextIndex < 0) {
        setHistoryIndex(-1);
        textRef.current = '';
        setText('');
        setCaret(0);
        return;
      }
      const history = activeHistory();
      setHistoryIndex(nextIndex);
      const next = history[nextIndex] ?? '';
      suggestions.stayClosedFor(next);
      textRef.current = next;
      setText(next);
      setCaret(next.length);
    }
  };

  const canSend = text.trim().length > 0 && !sending && !readOnlyReason;
  // 「/」誘導ヒント（実装C、Issue #338 followup）: 送信はブロックしない非ブロッキング注記。
  // slashCommandsUnseen（例: codex）のときのみ、入力が「/」で始まる間だけ表示する。
  // 候補が表示されている間は候補を優先し、ヒントは出さない。
  const showSlashCommandHint = slashCommandsUnseen === true && text.trimStart().startsWith('/') && !suggestions.open;

  return (
    <div className="thread-composer" {...dropTarget.handlers}>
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
      <InputSuggest idPrefix={suggestId} view={suggestions} />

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
      {!readOnlyReason && warning && (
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
          <span>{warning}</span>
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

      {readOnlyReason && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
          <div role="note" style={{ color: 'var(--text-dim)', fontSize: 'var(--font-xs)' }}>{readOnlyReason}</div>
          {readOnlyActions && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>{readOnlyActions}</div>}
        </div>
      )}
      <div className="thread-input">
        <FilePickButton
          label={t('promptBar.attach.label')}
          onFiles={(files) => { void attachments.attach(files); }}
          disabledReason={readOnlyReason}
          busy={attachments.progress.total > 0}
          icon="plus"
          size={THREAD_BUTTON_SIZE}
        />
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setHistoryIndex(-1);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          rows={1}
          disabled={sending || !!readOnlyReason}
          placeholder={t(isMobile ? 'promptBar.threadPlaceholderShort' : 'promptBar.threadPlaceholder')}
          aria-label={t('promptBar.placeholder')}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggestions.open}
          aria-controls={suggestions.open && suggestions.rows.length > 0 ? inputSuggestListId(suggestId) : undefined}
          aria-activedescendant={suggestions.open && suggestions.rows.length > 0 ? inputSuggestOptionId(suggestId, suggestions.highlight) : undefined}
          className="thread-textarea"
        />

        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            className="thread-tool"
            type="button"
            onClick={() => setHistoryOpen((o) => !o)}
            disabled={!!readOnlyReason}
            aria-haspopup="menu"
            aria-expanded={historyOpen}
            aria-label={t('promptBar.history')}
            title={t('promptBar.history')}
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
          className="thread-send"
        >
          {sending ? <Spinner size={14} /> : <Icon name="arrow-up" size={16} />}
        </button>
      </div>

      <AttachmentStatus progress={attachments.progress} failures={attachments.failures} onDismissFailures={attachments.dismissFailures} />

      {(sendError ?? refusal) && (
        <div role="alert" style={{ marginTop: 6, fontSize: 'var(--font-xs)', color: 'var(--danger)' }}>{sendError ?? refusal}</div>
      )}
      {footer}
    </div>
  );
}
