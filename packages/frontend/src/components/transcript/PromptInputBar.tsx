import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useServerPath } from '../../hooks/useServerPath';
import { MAX_FILE_QUERY_LENGTH, toHostFilePaths } from '../../lib/chatFileSearch';
import { uploadWindowAttachment } from '../../lib/windowAttachment';
import { outcomeOf } from '../../lib/requestOutcome';
import type { WindowViewMode } from '../../lib/windowViewMode';
import ChatComposer, { type SendRefusal } from './ChatComposer';
import { MediaScopeContext } from './mediaScope';
import { isErrorResponse } from './transcriptFormat';
import type { TranscriptErrorResponse } from './transcriptTypes';

interface PromptInputBarProps {
  readOnlyReason?: string;
  windowId: number;
  /** The server the window is on: `@` file paths are written in its host's form. */
  serverName: string;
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
   * 入力の候補（ハーネス由来のコマンド・スキル・エージェント）を取るための workerType。
   * 判明している場合のみ GET /api/input-candidates を1回取得する。未解決（pane-only 経路等）では
   * undefined — 候補は出さないが送信機能自体は損なわれない。
   */
  agentType?: string;
  contextHistory: string[];
  onSent: () => void;
  /** Where the record ends when the send starts (without entries loaded older at the front). */
  recordOffset?: () => number;
  /**
   * The pane accepted the text: `afterOffset` is the record position where it can appear. `addedToInput`: it was sent over
   * text the input already showed, which the record may have in front of it.
   */
  onAccepted?: (text: string, afterOffset: number, addedToInput: boolean) => void;
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
}

/**
 * ウィンドウのチャットの入力バー: 表示は ChatComposer、ここは送り先（resolve-window が固定したペインへの window-input と、
 * ウィンドウのホストへの添付）を持つ（Issue #69 仕様調整3: ペイン選択 UI は無い）。
 */
export default function PromptInputBar({ windowId, serverName, paneId, agentDetected, slashCommandsVisibleInLog, agentType, recordOffset, onAccepted, ...composer }: PromptInputBarProps) {
  const { t } = useTranslation('transcript');
  const pathApi = useServerPath(serverName);

  /** A window whose folder cannot be checked (409) has no files to offer: the `@` stays a plain character. */
  const searchFiles = async (query: string, signal: AbortSignal): Promise<string[]> => {
    if (query.length > MAX_FILE_QUERY_LENGTH) return [];
    const { status, body } = await callApiWithStatus('GET /api/windows/:id/files', { params: { id: String(windowId) }, query: { q: query } }, { signal });
    if (status === 409) return [];
    if (status !== 200) throw new Error(`HTTP ${status}`);
    return toHostFilePaths(pathApi, (body as { files: string[] }).files);
  };

  const send = async (text: string, overInput?: string): Promise<SendRefusal | null> => {
    const afterOffset = recordOffset ? recordOffset() : null;
    const outcome = await outcomeOf(callApiWithStatus('POST /api/transcripts/window-input', { body: { windowId, paneId, text, overInput } }) as Promise<unknown> as Promise<{ status: number; body: { ok: true } | TranscriptErrorResponse }>);
    if (outcome.kind === 'ok') {
      if (onAccepted && afterOffset !== null) onAccepted(text, afterOffset, overInput !== undefined);
      return null;
    }
    if (outcome.kind === 'unknown') return { message: t('promptBar.outcomeUnknown'), unknown: true };
    if (!isErrorResponse(outcome.body)) return { message: t('promptBar.sendError') };
    const { code, error, numbers, input } = outcome.body;
    if (!code) return { message: error };
    return {
      message: t(`promptBar.reject.${code}`, { defaultValue: error, numbers: numbers?.join(', ') }),
      input: code === 'input_not_empty' ? input : undefined,
    };
  };

  const mediaScope = useMemo(() => ({ scope: 'window' as const, id: windowId }), [windowId]);

  return (
    // The pictures attached here are read back from the window, also before it has a conversation to show.
    <MediaScopeContext value={mediaScope}>
      <ChatComposer
        {...composer}
        self={{ windowId }}
        send={send}
        sendTarget={paneId}
        upload={(file, options) => uploadWindowAttachment(windowId, file, options)}
        inputTarget={agentType ? { windowId } : undefined}
        searchFiles={agentType ? searchFiles : undefined}
        warning={agentDetected ? undefined : t('promptBar.agentNotDetectedWarning')}
        slashCommandsUnseen={slashCommandsVisibleInLog === false}
      />
    </MediaScopeContext>
  );
}
