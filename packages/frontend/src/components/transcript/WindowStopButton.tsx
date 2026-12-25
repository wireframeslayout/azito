import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { apiWithStatus } from '../../api/client';
import { StopButton, type SignalKey } from './StopButton';
import { isErrorResponse } from './transcriptFormat';
import type { TranscriptErrorResponse } from './transcriptTypes';

/**
 * ウィンドウのペインへの停止。既定の割り込みキーは、ウィンドウの workerType に対応するプロファイル（無い場合は 'C-c'。サーバー側
 * WindowInputService.resolveInterruptKey が解決する）。送り先ペインは resolve-window が返す paneId に固定する（Issue #69 仕様調整3）。
 */
export default function WindowStopButton({ windowId, paneId }: { windowId: number; paneId: string }) {
  const { t } = useTranslation('transcript');
  const stop = useCallback(async (action: 'interrupt' | 'key', key?: SignalKey) => {
    const { status, body } = await apiWithStatus<{ ok: true } | TranscriptErrorResponse>(
      '/transcripts/window-signal',
      { method: 'POST', body: JSON.stringify({ windowId, paneId, action, key }) },
    );
    if (status === 200 && !isErrorResponse(body)) return null;
    return isErrorResponse(body) ? body.error : t('liveStatus.stopError');
  }, [windowId, paneId, t]);
  return <StopButton onStop={stop} keys />;
}
