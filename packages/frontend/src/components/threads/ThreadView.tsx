import { useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { useWorkspaceTargets } from '../../hooks/useWorkspaceTargets';
import ReadScopeGate from '../ReadScopeGate';
import { Button, EmptyState, LoadingState, Notice } from '../ui';
import ConversationLayers from './ConversationLayers';
import ConversationTabs from './ConversationTabs';
import ThreadHeader from './ThreadHeader';
import type { ThreadDetail } from './threadTypes';
import { useShownConversation } from './useShownConversation';
import { useThreadDetail } from './useThreadDetail';
import '../chat/chat.css';
import '../transcript/transcript.css';
import './threads.css';

interface ThreadViewProps {
  threadId: number;
  /** The conversation the tab remembers or was asked for. */
  sessionId?: number;
  isVisible: boolean;
  /** `undefined`: the thread has none to show, and the tab keeps none. */
  onSelectSession: (sessionId: number | undefined) => void;
  onTitle: (title: string) => void;
  onClose: () => void;
}

export default function ThreadView(props: ThreadViewProps) {
  // Threads are for those who may operate: a `read` device is told so, and nothing of the thread is asked for.
  return (
    <ReadScopeGate>
      <Thread {...props} />
    </ReadScopeGate>
  );
}

function NoConversation({ thread }: { thread: ThreadDetail }) {
  const { t } = useTranslation('workspace');
  const { onOpenTask } = useWorkspaceTargets();
  if (thread.conversationList.length > 0) {
    return <EmptyState title={t('thread.noActive')} description={t('thread.noActiveHint')} />;
  }
  const { id, projectId, run } = thread;
  return (
    <EmptyState
      title={t('thread.noConversations')}
      action={projectId !== null && run && onOpenTask
        ? <Button onClick={() => onOpenTask(id, projectId)}>{t('frame.openElsewhere.open')}</Button>
        : undefined}
    />
  );
}

function Thread({ threadId, sessionId, isVisible, onSelectSession, onTitle, onClose }: ThreadViewProps) {
  const { t } = useTranslation('workspace');
  const idPrefix = useId();
  // Asked for as search does: the request finds the conversation's thread, this one or another.
  const { openChat } = useCrossProjectNavigation();
  const detail = useThreadDetail(threadId);
  const shown = useShownConversation(detail, sessionId, onSelectSession);
  const { data, error } = detail;
  useEffect(() => {
    if (data) onTitle(data.title);
    // The callback is made anew at every render; the name is what changes.
  }, [data?.title]);

  // Also over what was read before: the thread is gone.
  if (error?.code === 'thread_not_found') {
    return <EmptyState title={t('thread.notFound')} action={<Button onClick={onClose}>{t('frame.next.tabs.closeTab')}</Button>} />;
  }
  const retry = <Button size="sm" onClick={detail.refresh}>{t('chat:retry')}</Button>;
  if (!data) {
    return error
      ? <div role="alert"><EmptyState title={t('thread.loadFailed')} description={error.error} action={retry} /></div>
      : <LoadingState />;
  }
  return (
    <div className="thread-view">
      <ThreadHeader thread={data} />
      {error && (
        <div className="thread-notice">
          <Notice tone="danger" role="alert" sub={error.error} action={retry}>{t('thread.loadFailed')}</Notice>
        </div>
      )}
      {data.conversationList.length > 0 && (
        <ConversationTabs conversations={data.conversationList} selected={shown} onSelect={onSelectSession} idPrefix={idPrefix} />
      )}
      <div className="thread-body">
        <ConversationLayers
          conversations={data.conversationList}
          selected={shown}
          isVisible={isVisible}
          idPrefix={idPrefix}
          threadTitle={data.title}
          onOpenSession={openChat}
        />
        {shown === null && <NoConversation thread={data} />}
        {shown === undefined && !error && <LoadingState />}
      </div>
    </div>
  );
}
