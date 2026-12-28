import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { ClientRefusedError } from '../../api/operatorRequired';
import { TEXT_SEPARATOR, type Submitted } from '../../lib/chatOutbox';
import { uploadWindowAttachment } from '../../lib/windowAttachment';
import type { WindowViewMode } from '../../lib/windowViewMode';
import ChatComposer from './ChatComposer';
import { isErrorResponse } from './transcriptFormat';
import { useChatCommands } from './useChatCommands';
import { clearWindowOutboxRefusal, nextWindowOutboxInputId, registerWindowOutboxInput, submitWindowMessage, takeReturns, useWindowOutbox, type SendOutcome, type WindowOutboxInput } from './windowOutbox';

export const WINDOW_INPUT_TIMEOUT_MS = 60_000;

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
  contextHistory: string[];
  onSent: () => void;
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
  /** Whether this input bar is on screen; a hidden one takes no returned text. */
  isVisible?: boolean;
}

/**
 * ウィンドウのチャットの入力バー: 表示は ChatComposer、ここは送り先（resolve-window が固定したペインへの window-input と、
 * ウィンドウのホストへの添付）を持つ（Issue #69 仕様調整3: ペイン選択 UI は無い）。
 * 送る列・仮の発言・戻された文は、この入力欄ではなくウィンドウの送信箱（windowOutbox）が持つ。
 */
export default function PromptInputBar({ windowId, paneId, agentDetected, slashCommandsVisibleInLog, agentType, isVisible = true, ...composer }: PromptInputBarProps) {
  const { t } = useTranslation('transcript');
  const commands = useChatCommands(agentType);
  const { returns, refusal } = useWindowOutbox(windowId);
  const { readOnlyReason } = composer;
  const inputRef = useRef<WindowOutboxInput | null>(null);
  if (inputRef.current === null) {
    inputRef.current = { id: nextWindowOutboxInputId(), isVisible, isWritable: !readOnlyReason };
  }
  inputRef.current.isVisible = isVisible;
  inputRef.current.isWritable = !readOnlyReason;
  const [returned, setReturned] = useState<{ text: string; token: number } | null>(null);
  const returnTokenRef = useRef(0);

  useLayoutEffect(() => {
    const input = inputRef.current!;
    return registerWindowOutboxInput(windowId, input);
  }, [windowId]);

  // The input the outbox chose takes what could not be sent: in written order, in front of what it is writing.
  useEffect(() => {
    if (!isVisible || readOnlyReason || returns.length === 0) return;
    const taken = takeReturns(windowId, inputRef.current!.id);
    if (taken.length === 0) return;
    const text = taken.map((item) => item.text).join(TEXT_SEPARATOR);
    returnTokenRef.current += 1;
    setReturned({ text, token: returnTokenRef.current });
  }, [isVisible, readOnlyReason, returns, windowId]);

  const submit = (text: string): Promise<Submitted> => submitWindowMessage(windowId, {
    text,
    inputId: inputRef.current!.id,
    blockedReason: t('promptBar.waitingNotSent'),
    send: async (): Promise<SendOutcome> => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve('timeout');
        }, WINDOW_INPUT_TIMEOUT_MS);
      });
      try {
        let answer: Awaited<ReturnType<typeof callApiWithStatus<'POST /api/transcripts/window-input'>>> | 'timeout';
        try {
          answer = await Promise.race([
            callApiWithStatus('POST /api/transcripts/window-input', { body: { windowId, paneId, text } }, { signal: controller.signal }),
            timeout,
          ]);
        } catch (err) {
          // Refused before reaching the pane (the hub's or the screen's access refusal): put the text back.
          if (err instanceof ClientRefusedError) return { kind: 'refused', error: err.message };
          if (err instanceof Error && (err.message === 'Unauthorized' || err.message === 'OperatorRequired')) {
            return { kind: 'refused', error: t('promptBar.sendError') };
          }
          // The request may or may not have reached the pane: nothing is sent again, and the bubble says so.
          return { kind: 'unknown' };
        }
        if (answer === 'timeout') return { kind: 'unknown' };
        const { status, body } = answer;
        if (status >= 200 && status < 300 && !isErrorResponse(body)) return { kind: 'accepted' };
        if (status >= 400 && status < 500) {
          const error = !isErrorResponse(body)
            ? t('promptBar.sendError')
            : body.code ? t(`promptBar.reject.${body.code}`, { defaultValue: body.error }) : body.error;
          return { kind: 'refused', error };
        }
        // 5xx (or a body that says it failed): the text may have reached the pane. Not resent; put back nowhere.
        return { kind: 'unknown' };
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    },
  });

  return (
    <ChatComposer
      {...composer}
      windowId={windowId}
      returned={returned}
      submit={submit}
      refusal={isVisible && !readOnlyReason ? refusal : null}
      onEdit={() => clearWindowOutboxRefusal(windowId)}
      upload={(file) => uploadWindowAttachment(windowId, file)}
      commands={commands}
      warning={agentDetected ? undefined : t('promptBar.agentNotDetectedWarning')}
      slashCommandsUnseen={slashCommandsVisibleInLog === false}
    />
  );
}
