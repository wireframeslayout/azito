import { useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import type { WindowViewMode } from '../../lib/windowViewMode';
import ConversationView from './ConversationView';
import PromptInputBar from './PromptInputBar';
import { readSubagent } from './readTranscript';
import { SubagentLinkContext } from './subagentLink';
import { useSubagents } from './useSubagents';
import { useSubagentView } from './useSubagentView';
import type { TranscriptSource } from './useTranscriptFeed';

interface Props {
  windowId: number;
  serverName: string;
  sessionId: string;
  agentType: string;
  paneId: string;
  agentDetected: boolean;
  slashCommandsVisibleInLog?: boolean;
  viewMode?: WindowViewMode;
  onChangeViewMode?: (mode: WindowViewMode) => void;
  isVisible?: boolean;
  onParentChanged: () => void;
  /** The place in the window's toolbar for the subagents' button; null until it is there. */
  headerSlot: HTMLElement | null;
}

/** A window's chat with its subagents. */
export default function SubagentChat({ windowId, sessionId, onParentChanged, headerSlot, ...conversationProps }: Props) {
  const { t } = useTranslation('transcript');
  const { serverName, paneId, agentDetected, agentType, viewMode, onChangeViewMode } = conversationProps;
  const fetchList = useCallback(
    () => callApiWithStatus('GET /api/transcripts/windows/:windowId/subagents', { params: { windowId: String(windowId) }, query: { sessionId } }),
    [windowId, sessionId],
  );
  const subagents = useSubagents({ fetchList, sessionId, enabled: true, isVisible: conversationProps.isVisible, onParentChanged });
  useNotificationChannel({
    onSubagentsUpdated: (payload) => { if (payload.windowId === windowId && payload.sessionId === sessionId) subagents.refresh(); },
    onConnected: subagents.refresh,
  });
  const sourceFor = useCallback((agentId: string): TranscriptSource => ({
    read: <T,>(query: string) => readSubagent<T>(`/transcripts/windows/${windowId}/subagents/${encodeURIComponent(agentId)}/entries?sessionId=${encodeURIComponent(sessionId)}&${query}`),
    // 409 は、このサブエージェントがもう親の会話のものではないとき。
    onConflict: onParentChanged,
  }), [windowId, sessionId, onParentChanged]);
  const view = useSubagentView({
    subagents,
    sourceFor,
    isVisible: conversationProps.isVisible,
    // Nothing is asked of the person while a subagent is read: a window's questions are not polled then.
    waiting: false,
    composer: (draftKey) => (
      <PromptInputBar
        readOnlyReason={t('subagents.readOnly')}
        windowId={windowId}
        serverName={serverName}
        paneId={paneId}
        draftKey={draftKey}
        agentDetected={agentDetected}
        agentType={agentType}
        contextHistory={[]}
        onSent={() => {}}
        viewMode={viewMode}
        onChangeViewMode={onChangeViewMode}
      />
    ),
  });
  return (
    <SubagentLinkContext value={view.openerFor}>
      <ConversationView windowId={windowId} sessionId={sessionId} cover={view.cover} {...conversationProps} />
      {headerSlot && createPortal(view.panel.render(), headerSlot)}
    </SubagentLinkContext>
  );
}
