import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { failureOf } from '../lib/failureReason';
import { useToast } from './useToast';

/** Splits the pane a menu was opened on, addressed by windowId, by mux ref, or by a tmux target. */
export function useSplitPane() {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  return useCallback(async (serverName: string, target: string, direction: 'h' | 'v', windowId?: number, ref?: string, ordinal?: number) => {
    let request: Promise<unknown>;
    if (windowId != null) {
      request = api(`/windows/${windowId}/panes`, { method: 'POST', body: JSON.stringify({ direction, ordinal }) });
    } else if (ref) {
      request = api(`/servers/${encodeURIComponent(serverName)}/mux/windows/${encodeURIComponent(ref)}/panes`, { method: 'POST', body: JSON.stringify({ direction, ordinal }) });
    } else {
      const colonIdx = target.indexOf(':');
      if (colonIdx < 0) {
        showToast(t('workspace:pane.splitTargetUnknown'));
        return;
      }
      const sessionName = target.substring(0, colonIdx);
      const rest = target.substring(colonIdx + 1);
      const dotIdx = rest.indexOf('.');
      if (dotIdx < 0) return;
      const windowIndex = parseInt(rest.substring(0, dotIdx), 10);
      if (isNaN(windowIndex)) return;
      request = api(`/servers/${serverName}/sessions/${sessionName}/windows/${windowIndex}/panes`, { method: 'POST', body: JSON.stringify({ direction }) });
    }
    const failure = await failureOf(request);
    if (failure) return showToast(t('workspace:pane.splitFailed', { error: failure }));
    showToast(t(direction === 'h' ? 'workspace:pane.splitSuccessH' : 'workspace:pane.splitSuccessV'));
  }, [showToast, t]);
}
