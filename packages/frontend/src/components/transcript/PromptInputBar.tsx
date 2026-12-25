import { useTranslation } from 'react-i18next';
import { apiWithStatus } from '../../api/client';
import { uploadWindowAttachment } from '../../lib/windowAttachment';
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
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
}

/**
 * ウィンドウのチャットの入力バー: 表示は ChatComposer、ここは送り先（resolve-window が固定したペインへの window-input と、
 * ウィンドウのホストへの添付）を持つ（Issue #69 仕様調整3: ペイン選択 UI は無い）。
 */
export default function PromptInputBar({ windowId, paneId, agentDetected, slashCommandsVisibleInLog, agentType, ...composer }: PromptInputBarProps) {
  const { t } = useTranslation('transcript');
  const commands = useChatCommands(agentType);

  const send = async (text: string): Promise<string | null> => {
    const { status, body } = await apiWithStatus<{ ok: true } | TranscriptErrorResponse>(
      '/transcripts/window-input',
      { method: 'POST', body: JSON.stringify({ windowId, paneId, text }) },
    );
    if (status === 200 && !isErrorResponse(body)) return null;
    if (!isErrorResponse(body)) return t('promptBar.sendError');
    return body.code ? t(`promptBar.reject.${body.code}`, { defaultValue: body.error }) : body.error;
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
