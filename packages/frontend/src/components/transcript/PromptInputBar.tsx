import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { uploadWindowAttachment } from '../../lib/windowAttachment';
import { outcomeOf } from '../../lib/requestOutcome';
import type { WindowViewMode } from '../../lib/windowViewMode';
import ChatComposer from './ChatComposer';
import { isErrorResponse } from './transcriptFormat';
import type { TranscriptErrorResponse } from './transcriptTypes';
import { useChatCommands } from './useChatCommands';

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
  /** Where the record ends when the send starts (without entries loaded older at the front). */
  recordOffset?: () => number;
  /** The pane accepted the text: `afterOffset` is the record position where it can appear. */
  onAccepted?: (text: string, afterOffset: number) => void;
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
}

/**
 * ウィンドウのチャットの入力バー: 表示は ChatComposer、ここは送り先（resolve-window が固定したペインへの window-input と、
 * ウィンドウのホストへの添付）を持つ（Issue #69 仕様調整3: ペイン選択 UI は無い）。
 */
export default function PromptInputBar({ windowId, paneId, agentDetected, slashCommandsVisibleInLog, agentType, recordOffset, onAccepted, ...composer }: PromptInputBarProps) {
  const { t } = useTranslation('transcript');
  const commands = useChatCommands(agentType);

  const send = async (text: string): Promise<string | null> => {
    const afterOffset = recordOffset ? recordOffset() : null;
    const outcome = await outcomeOf(callApiWithStatus('POST /api/transcripts/window-input', { body: { windowId, paneId, text } }) as Promise<unknown> as Promise<{ status: number; body: { ok: true } | TranscriptErrorResponse }>);
    if (outcome.kind === 'ok') {
      if (onAccepted && afterOffset !== null) onAccepted(text, afterOffset);
      return null;
    }
    if (outcome.kind === 'unknown') return t('promptBar.outcomeUnknown');
    if (!isErrorResponse(outcome.body)) return t('promptBar.sendError');
    return outcome.body.code ? t(`promptBar.reject.${outcome.body.code}`, { defaultValue: outcome.body.error }) : outcome.body.error;
  };

  return (
    <ChatComposer
      {...composer}
      send={send}
      upload={(file) => uploadWindowAttachment(windowId, file)}
      commands={commands}
      warning={agentDetected ? undefined : t('promptBar.agentNotDetectedWarning')}
      slashCommandsUnseen={slashCommandsVisibleInLog === false}
    />
  );
}
