import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { referencedNumbers, referenceSpans } from '@azito/shared';
import { useConversationDirectory } from '../../hooks/useConversationDirectory';
import { suggestConversations, type ReferenceSender } from '../../lib/conversationDirectory';
import { ReferenceRow } from './ReferenceRow';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { FilePickButton } from '../ui/FilePickButton';
import { Spinner } from '../ui/Spinner';
import { TerminalChatToggle } from '../ui/TerminalChatToggle';
import type { WindowViewMode } from '../../lib/windowViewMode';
import {
  beginSend, dismissRestored, endComposing, getDraft, giveBack, recallAttachments, removeAttachment, saveNow,
  setAttachmentCheck, setSendError, startComposing, takeForSubmit, useComposerDraft, writeDraft, type ChosenOption,
} from './composerDraftStore';
import { textWithoutWord } from './suggestWords';
import type { Submitted } from '../../lib/chatOutbox';
import { loadHistory, pushHistory } from './inputHistory';
import { InputBlockedNotice } from './InputBlockedNotice';
import { useBlockedSend, type BlockedSend } from './useBlockedSend';
import type { VisibleInput } from './transcriptTypes';
import { HistoryPopover } from './HistoryPopover';
import InputSuggest, { inputSuggestListId, inputSuggestOptionId } from './InputSuggest';
import { useInputCandidates, type InputCandidatesTarget } from './useInputCandidates';
import { MAX_CONVERSATION_ROWS, useInputSuggest, type ComposerAction } from './useInputSuggest';
import type { TextReplacement } from './suggestWords';
import { ComposerAttachmentRow } from './ComposerAttachmentRow';
import { sendBlockOf, storedOf } from './composerAttachments';
import { isAttachedIn } from '../../lib/messageAttachments';
import { attachFiles, type UploadAttachment } from './composerUploads';
import { useFileDropTarget } from '../../hooks/useFileDropTarget';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useToastClearance } from '../../hooks/useToastClearance';
import { isImeKey } from '../../lib/ime';

const THREAD_BUTTON_SIZE = 32;
const TEXTAREA_MAX_HEIGHT = 120;
const RESTORED_HINT_MS = 1500;

/** Why a message was not taken. `input`: what the agent's input shows, when the message can be sent over it. */
export interface SendRefusal {
  message: string;
  input?: VisibleInput;
  /** Whether the message may have arrived. */
  unknown?: boolean;
}

export interface ChatComposerProps {
  /** Set: nothing can be typed or sent, and this says why. */
  readOnlyReason?: string;
  /** What can be done about it, on the same line as the reason. */
  readOnlyActions?: ReactNode;
  /** Which text this input shows and writes; inputs with the same key show the same one (`composerDraftStore`). */
  draftKey: string;
  /** The conversation this input writes in. Set: `@` also offers chats and windows. */
  self?: ReferenceSender;
  /** AZITO's own operations offered beside the agent's commands. */
  actions?: readonly ComposerAction[];
  /**
   * Sends one message: null when it was taken, otherwise why not (the text then stays). Not used where `submit` is set.
   * `overInput` is the fingerprint of the refusal's `input`, given only when the person chose to send anyway.
   */
  send?: (text: string, overInput?: string) => Promise<SendRefusal | null>;
  /** Where `send` sends to. A refusal is not offered to be sent again once this differs. */
  sendTarget?: string;
  /**
   * Takes a message off the input at once, to be shown as being sent; the next one can be written and sent meanwhile. Set
   * instead of `send` where the view shows what is on its way.
   */
  submit?: (text: string) => Promise<Submitted>;
  /** Stores an attached file where the agent can read it. */
  upload: UploadAttachment;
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
export default function ChatComposer({ actions, readOnlyReason: givenReason, readOnlyActions, draftKey, self, send, sendTarget, submit, refusal, upload, inputTarget, searchFiles, footer, warning, slashCommandsUnseen, contextHistory, onSent, viewMode, onChangeViewMode }: ChatComposerProps) {
  const { t } = useTranslation('transcript');
  const [historyOpen, setHistoryOpen] = useState(false);
  const draft = useComposerDraft(draftKey);
  const { text, attachments } = draft;
  const readOnlyReason = givenReason ?? (draft.handingOver ? t('promptBar.handingOver') : undefined);
  // The cursor counts only for the text it was seen in: a change from elsewhere opens no suggestions.
  const [cursor, setCursor] = useState({ caret: 0, text });
  const caret = cursor.text === text ? cursor.caret : 0;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  useToastClearance(composerRef, true);
  const keyRef = useRef(draftKey);
  keyRef.current = draftKey;
  // Seen from the conversation the input shows now: an upload goes on for the one it was attached in.
  const attach = (files: File[]) => {
    setHistoryIndex(-1);
    void attachFiles(draftKey, files, upload);
  };
  const composingRef = useRef<string | null>(null);
  const [historyIndex, setHistoryIndex] = useState(-1); // -1 = 履歴を辿っていない
  /** The key this input sent for and has no answer to: it is disabled until then. */
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const sending = sendingKey === draftKey;
  const write = (next: string, nextCaret = next.length, replaced?: { start: number; end: number }) => {
    setCursor({ caret: nextCaret, text: next });
    writeDraft(draftKey, next, replaced);
  };
  const writeRef = useRef(write);
  writeRef.current = write;
  /** What was selected just before an edit of the input. */
  const replacedRef = useRef<{ start: number; end: number } | undefined>(undefined);

  // ─── ファイル添付: ホストの利用者のホーム（~/.azito/attachments）へ置き、入力欄の下に並べる。パスは送るときに文の後ろへ足す ───
  const isMobile = useIsMobile();
  // スマホではドロップを無効にする（ボタンと貼り付けのみ）。FileDropZone 側も mobile では何もしない。
  const dropTarget = useFileDropTarget({ enabled: !isMobile && !readOnlyReason, onFiles: attach });
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return; // テキストの貼り付けは既定の動きのまま
    e.preventDefault();
    attach(files);
  };

  // ─── 入力の候補（`/`・`$`・`@`）───
  const inputCandidates = useInputCandidates(inputTarget);

  useLayoutEffect(() => {
    // An input drawn with text has its cursor in front of it: what is typed would go there.
    const el = inputRef.current!;
    el.setSelectionRange(el.value.length, el.value.length);
    // The browser's own event, which every kind of edit sends before changing the text.
    const noteReplaced = () => { replacedRef.current = { start: el.selectionStart, end: el.selectionEnd }; };
    // Backspace right behind a reference takes the whole of it. During a conversion it is the IME's.
    const deleteReference = (event: InputEvent) => {
      if (event.inputType !== 'deleteContentBackward' || event.isComposing || composingRef.current !== null) return;
      if (el.selectionStart !== el.selectionEnd) return;
      const span = referenceSpans(el.value).find((s) => s.end === el.selectionStart);
      if (!span) return;
      event.preventDefault();
      replacedRef.current = { start: span.start, end: span.end };
      el.setSelectionRange(span.start, span.end);
      // The browser's own delete keeps Ctrl+Z working; where it cannot be used the text is written here.
      if (document.execCommand?.('delete')) return;
      flushSync(() => writeRef.current(el.value.slice(0, span.start) + el.value.slice(span.end), span.start, span));
      el.setSelectionRange(span.start, span.start);
    };
    el.addEventListener('beforeinput', noteReplaced);
    el.addEventListener('beforeinput', deleteReference);
    return () => {
      el.removeEventListener('beforeinput', noteReplaced);
      el.removeEventListener('beforeinput', deleteReference);
      // Drawn away while converting: no end of the conversion will come.
      if (composingRef.current !== null) endComposing(composingRef.current);
    };
  }, []);
  useEffect(() => setHistoryIndex(-1), [draftKey]);

  // 下書きから戻した文の「復元」は短時間だけ出す。
  useEffect(() => {
    if (!draft.restored) return undefined;
    const timer = setTimeout(() => dismissRestored(draftKey), RESTORED_HINT_MS);
    return () => clearTimeout(timer);
  }, [draftKey, draft.restored]);

  // テキスト内容に応じて textarea の高さを追従させる（ユーザー入力・履歴挿入・送信後クリアの全経路）。
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT) + 'px';
  }, [text]);

  /** `submit` の送信: 送る文は置き場から外してある（入力欄はすぐ空く）。送れなかった文は、その後に書いた文の前へ戻す。 */
  const detached = async (value: string, take: (text: string) => Promise<Submitted>) => {
    setHistoryIndex(-1);
    const taking = take(value);
    onSent();
    let outcome: Submitted;
    try {
      outcome = await taking;
    } catch (err) {
      outcome = { error: err instanceof Error ? err.message : t('promptBar.sendError'), restore: [value] };
    }
    if (outcome === null) { pushHistory(value); return; }
    if (outcome === 'returned') return;
    const { error, restore } = outcome;
    // 入力欄がもう無くても（タブを離れた、別の会話になった）、その会話の文へ戻る。
    giveBack(draftKey, restore);
    setSendError(draftKey, error);
  };

  /** AZITO の操作: claude には送らない。できたら入力欄には `rest` だけが残り、できなければ理由を出して文は残る。 */
  const runAction = (action: ComposerAction, argument: string, rest: string) => {
    const refused = action.run(argument);
    setSendError(draftKey, refused);
    if (refused !== null) return;
    suggestions.stayClosedFor(rest);
    replaceAll(rest);
    setHistoryIndex(-1);
    saveNow(draftKey);
  };

  // 送る文は置き場が決める（`option` は候補の選択肢: その文だけを送る）。描画のときの `text` は送らない。
  const sendText = async (option?: ChosenOption) => {
    if (readOnlyReason) return;
    // By the first word, whatever follows it: that is AZITO's own operation, never a message to the agent.
    const [, word, argument = ''] = (option ? null : /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(getDraft(draftKey).text.trim())) ?? [];
    const action = actions?.find((candidate) => candidate.name === word);
    if (action) {
      runAction(action, argument, '');
      return;
    }
    if (submit) {
      const taken = takeForSubmit(draftKey, option);
      if (taken !== null) void detached(taken, submit);
      return;
    }

    await dispatch(option);
  };

  /** Sends what the store gives and waits for the answer. `resend`: the refusal the person chose to send anyway. */
  const dispatch = async (option?: ChosenOption, resend?: BlockedSend) => {
    const started = beginSend(draftKey, option);
    if (!started) return;
    // Something that waited went in just now: what would be sent is not the message that was refused.
    if (resend && started.text !== resend.value) {
      started.settle(t('promptBar.reject.input_not_empty'));
      blocked.setBlocked(null);
      return;
    }
    const { revision } = getDraft(draftKey);
    // The notice stays, with its button busy, over the send it started itself.
    if (resend) {
      blocked.focusAfterSend();
      blocked.setBlocked({ ...resend, revision: getDraft(draftKey).revision });
    } else {
      blocked.setBlocked(null);
    }
    setSendingKey(draftKey);
    let refusal: SendRefusal | null;
    try {
      refusal = await (resend ? send!(started.text, resend.input.fingerprint) : send!(started.text));
    } catch (err) {
      refusal = { message: err instanceof Error ? err.message : t('promptBar.sendError'), unknown: true };
    }
    setSendingKey(null);
    started.settle(refusal === null ? null : refusal.message, refusal?.unknown);
    // An answer that arrives under another conversation leaves that one's notice alone.
    if (keyRef.current === draftKey) {
      const after = getDraft(draftKey);
      // Not offered when the text or what is attached changed during the send: only the reason is shown.
      blocked.setBlocked(refusal?.input && after.revision === revision
        ? { value: started.text, option, draft: after.text, revision, target: sendTarget, draftKey, input: refusal.input, changed: resend !== undefined }
        : null);
    }
    if (refusal !== null) return;
    setHistoryIndex(-1);
    pushHistory(started.text);
    onSent();
  };

  const handleSend = () => sendText();

  const busy = sending || draft.sending;
  const blocked = useBlockedSend({ draft: text, revision: draft.revision, target: sendTarget, draftKey, readOnly: !!readOnlyReason, busy, inputRef });
  const shownBlocked = blocked.shown;
  // The notice says why, so the line is not shown with it.
  const errorText = shownBlocked ? null : draft.sendError ?? refusal;
  const suggestId = useId();
  const suggestTargetKey = `${inputTarget ? ('sessionId' in inputTarget ? `session:${inputTarget.sessionId}` : `window:${inputTarget.windowId}`) : 'none'}:${draftKey}`;
  const replaceSuggestText = (next: TextReplacement): void => {
    flushSync(() => {
      write(next.text, next.caret);
      setHistoryIndex(-1);
    });
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    }
  };
  // ─── 相手（`@W-41`）───
  const directory = useConversationDirectory();
  const references = directory && self ? { directory, self } : null;
  const isNaming = references !== null && text.includes('@');
  useEffect(() => {
    if (isNaming) return directory?.readTitles();
  }, [isNaming]);
  const findConversations = references ? (query: string) => suggestConversations(references.directory.entries, query, references.self, MAX_CONVERSATION_ROWS)
    .map((entry) => ({
      number: entry.number,
      name: entry.name,
      isNumbered: entry.item.untitled === true,
      description: [t(`references.kinds.${entry.kind}`), entry.projectName, entry.serverName, t(`references.states.${entry.state}`)].join(' · '),
    })) : undefined;
  const removeReference = (number: number) => {
    let next = text;
    for (const span of referenceSpans(text).filter((s) => s.number === number).reverse()) {
      next = next.slice(0, span.start) + next.slice(span.end).replace(/^ /, '');
    }
    write(next);
    inputRef.current?.focus();
  };

  const suggestions = useInputSuggest({
    text,
    caret,
    targetKey: suggestTargetKey,
    enabled: !readOnlyReason && !sending,
    candidates: inputCandidates.candidates,
    status: inputCandidates.status,
    searchFiles,
    findConversations,
    actions,
    onRunAction: runAction,
    onReplaceText: replaceSuggestText,
    onSendOption: (value, word) => {
      // Nothing can be sent while a send has no answer: what is written stays as it is.
      if (busy) return;
      suggestions.stayClosedFor(textWithoutWord(text, word));
      void sendText({ value, word, seen: text });
    },
    reload: () => { inputCandidates.reload(); inputRef.current?.focus(); },
  });

  // 履歴の優先順位（Issue #69 仕様調整4）: 会話トランスクリプトの user 発話（contextHistory）を
  // 主ソースとし、それが0件のとき（セッション未確立の pane-only モード等）のみ localStorage の
  // ローカル送信履歴にフォールバックする。
  const activeHistory = useCallback(
    () => (contextHistory.length > 0 ? contextHistory : loadHistory()),
    [contextHistory],
  );

  /** An earlier message in place of what is written: its text, and its attachments as attachments. */
  const recall = (message: string) => {
    // The history spans other conversations too: only what was attached in this one becomes an attachment again.
    const value = recallAttachments(draftKey, message, self ? isAttachedIn(self) : () => false);
    suggestions.stayClosedFor(value);
    replaceAll(value);
  };

  const insertFromHistory = (message: string) => {
    recall(message);
    setHistoryIndex(-1);
    setHistoryOpen(false);
    inputRef.current?.focus();
  };

  /** Puts another text in place of all that is written. */
  const replaceAll = (next: string) => write(next, next.length, { start: 0, end: text.length });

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

    // Not over files attached here: the message recalled would take their place.
    if (e.key === 'ArrowUp' && ((text.length === 0 && attachments.length === 0) || historyIndex !== -1)) {
      const history = activeHistory();
      if (history.length === 0) return;
      const nextIndex = Math.min(historyIndex + 1, history.length - 1);
      if (nextIndex === historyIndex) return;
      e.preventDefault();
      setHistoryIndex(nextIndex);
      recall(history[nextIndex]);
      return;
    }
    if (e.key === 'ArrowDown' && historyIndex !== -1) {
      e.preventDefault();
      const nextIndex = historyIndex - 1;
      if (nextIndex < 0) {
        setHistoryIndex(-1);
        recall('');
        return;
      }
      setHistoryIndex(nextIndex);
      recall(activeHistory()[nextIndex] ?? '');
    }
  };

  const sendBlock = sendBlockOf(attachments);
  const sendBlockId = useId();
  const canSend = (text.trim().length > 0 || storedOf(attachments).length > 0) && sendBlock === null && !busy && !readOnlyReason;
  // A file whose presence could not be asked about does not stop the send, and that is said.
  const sendNote = sendBlock ? t(`promptBar.attach.blocked.${sendBlock}`)
    : storedOf(attachments).some((item) => item.check !== 'ok') ? t('promptBar.attach.blocked.unconfirmed') : null;
  // 「/」誘導ヒント（実装C、Issue #338 followup）: 送信はブロックしない非ブロッキング注記。
  // slashCommandsUnseen（例: codex）のときのみ、入力が「/」で始まる間だけ表示する。
  // 候補が表示されている間は候補を優先し、ヒントは出さない。
  const showSlashCommandHint = slashCommandsUnseen === true && text.trimStart().startsWith('/') && !suggestions.open;

  return (
    <div ref={composerRef} className="thread-composer" {...dropTarget.handlers}>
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
      {!readOnlyReason && draft.restored && (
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
          onFiles={attach}
          disabledReason={readOnlyReason}
          busy={sendBlock === 'uploading'}
          icon="plus"
          size={THREAD_BUTTON_SIZE}
        />
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => {
            write(e.target.value, e.target.selectionStart, replacedRef.current);
            replacedRef.current = undefined;
            setHistoryIndex(-1);
          }}
          onSelect={(e) => setCursor({ caret: e.currentTarget.selectionStart, text: e.currentTarget.value })}
          onCompositionStart={() => { composingRef.current = draftKey; startComposing(draftKey); }}
          onCompositionEnd={() => { endComposing(composingRef.current!); composingRef.current = null; }}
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
          aria-activedescendant={suggestions.open && suggestions.highlight >= 0 ? inputSuggestOptionId(suggestId, suggestions.highlight) : undefined}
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
          aria-describedby={sendBlock ? sendBlockId : undefined}
          title={t('promptBar.sendWithShortcut')}
          className="thread-send"
        >
          {busy ? <Spinner size={14} /> : <Icon name="arrow-up" size={16} />}
        </button>
      </div>

      {references && !readOnlyReason && (
        <ReferenceRow numbers={referencedNumbers(text)} directory={references.directory} onRemove={removeReference} disabled={busy} />
      )}

      <ComposerAttachmentRow
        attachments={attachments}
        onRemove={(id) => { setHistoryIndex(-1); removeAttachment(draftKey, id); inputRef.current?.focus(); }}
        onChecked={(id, check, size) => setAttachmentCheck(draftKey, id, check, size)}
        disabled={busy || draft.handingOver}
      />
      <div id={sendBlockId} className="attachment-note" role="status">{sendNote}</div>

      {shownBlocked && (
        <InputBlockedNotice
          text={shownBlocked.input.text}
          truncated={shownBlocked.input.truncated}
          changed={shownBlocked.changed}
          sending={busy}
          onSendAnyway={() => { void dispatch(shownBlocked.option, shownBlocked); }}
        />
      )}

      {errorText && (
        <div role="alert" style={{ marginTop: 6, fontSize: 'var(--font-xs)', color: 'var(--danger)' }}>{errorText}</div>
      )}
      {footer}
    </div>
  );
}
