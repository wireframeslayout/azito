import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { ClientRefusedError } from '../../api/operatorRequired';
import type { Submitted } from '../../lib/chatOutbox';
import { uploadWindowAttachment } from '../../lib/windowAttachment';
import type { WindowViewMode } from '../../lib/windowViewMode';
import ChatComposer from './ChatComposer';
import { isErrorResponse } from './transcriptFormat';
import { useChatCommands } from './useChatCommands';
import type { WindowEchoController } from './windowEcho';
import { createWindowSendQueue, type SendOutcome, type WindowSendQueue } from './windowSendQueue';

export interface WindowEchoTarget {
  controller: WindowEchoController;
  /** IDs of the entries known just before sending; null while the conversation is not known. */
  knownKeys: () => ReadonlySet<string> | null;
  /** Reads what came in now; `capture` gets the IDs known after that read, before they are rendered. */
  readNow?: (capture?: (keys: ReadonlySet<string>) => void) => Promise<boolean>;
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
  contextHistory: string[];
  onSent: () => void;
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
  /** The sender's provisional bubbles: the sender removes, replaces or marks them. */
  windowEcho: WindowEchoTarget;
  /** The window's sending column; given by the window so it survives the view being made again. */
  sendQueue?: WindowSendQueue;
}

/**
 * ウィンドウのチャットの入力バー: 表示は ChatComposer、ここは送り先（resolve-window が固定したペインへの window-input と、
 * ウィンドウのホストへの添付）を持つ（Issue #69 仕様調整3: ペイン選択 UI は無い）。
 */
export default function PromptInputBar({ windowId, paneId, agentDetected, slashCommandsVisibleInLog, agentType, windowEcho, sendQueue, ...composer }: PromptInputBarProps) {
  const { t } = useTranslation('transcript');
  const commands = useChatCommands(agentType);
  const queue = useMemo(() => sendQueue ?? createWindowSendQueue(), [sendQueue, windowId]);

  const submit = (text: string): Promise<Submitted> => {
    const controller = windowEcho.controller;
    const localId = controller.begin(text, windowEcho.knownKeys());
    return queue.submit({
      draftKey: composer.draftKey,
      text,
      prepare: async () => {
        if (!windowEcho.readNow) return;
        await windowEcho.readNow((keys) => controller.addKnown(localId, keys));
        const known = windowEcho.knownKeys();
        if (known) controller.addKnown(localId, known);
      },
      send: async (): Promise<SendOutcome> => {
        let answer: { status: number; body: unknown };
        try {
          answer = await callApiWithStatus('POST /api/transcripts/window-input', { body: { windowId, paneId, text } });
        } catch (err) {
          // Refused before reaching the pane (the hub's or the screen's access refusal): put the text back.
          if (err instanceof ClientRefusedError) return { kind: 'refused', error: err.message };
          if (err instanceof Error && (err.message === 'Unauthorized' || err.message === 'OperatorRequired')) {
            return { kind: 'refused', error: t('promptBar.sendError') };
          }
          // The request may or may not have reached the pane: nothing is sent again, and the bubble says so.
          return { kind: 'unknown' };
        }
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
      },
      accepted: () => {
        controller.accepted(localId);
        if (windowEcho.readNow) void windowEcho.readNow();
      },
      refused: () => controller.refused(localId),
      unknown: () => controller.unknown(localId),
      blockedReason: t('promptBar.waitingNotSent'),
    });
  };

  return (
    <ChatComposer
      {...composer}
      submit={submit}
      upload={(file) => uploadWindowAttachment(windowId, file)}
      commands={commands}
      warning={agentDetected ? undefined : t('promptBar.agentNotDetectedWarning')}
      slashCommandsUnseen={slashCommandsVisibleInLog === false}
    />
  );
}
