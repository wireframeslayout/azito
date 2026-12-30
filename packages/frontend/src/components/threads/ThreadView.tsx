import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { useWorkspaceTargets } from '../../hooks/useWorkspaceTargets';
import ReadScopeGate from '../ReadScopeGate';
import { ThreadActivityContext, type ActivityHost } from './activity/threadActivityContext';
import { Button, EmptyState, LoadingState, Notice } from '../ui';
import ConversationLayers from './ConversationLayers';
import ConversationTabs from './ConversationTabs';
import ThreadArchivedBar from './ThreadArchivedBar';
import ThreadComposer from './ThreadComposer';
import ThreadFailureNotice from './ThreadFailureNotice';
import ThreadHeader from './ThreadHeader';
import ThreadPanes from './ThreadPanes';
import type { ThreadDetail } from './threadTypes';
import { useShownConversation } from './useShownConversation';
import { useThreadArchive } from './useThreadArchive';
import { useThreadCompose } from './useThreadCompose';
import { useThreadDetail } from './useThreadDetail';
import { threadPanelId, useThreadTabs, type ThreadTabHost } from './useThreadTabs';
import '../chat/chat.css';
import '../transcript/transcript.css';
import './threads.css';

interface ThreadViewProps extends ThreadTabHost {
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

/** A thread with a run and no conversation is worked on in the current screen. */
function OpenTaskButton({ thread }: { thread: ThreadDetail }) {
  const { t } = useTranslation('workspace');
  const { onOpenTask } = useWorkspaceTargets();
  const { id, projectId, run } = thread;
  if (projectId === null || !run || !onOpenTask) return null;
  return <Button size="sm" onClick={() => onOpenTask(id, projectId)}>{t('frame.openElsewhere.open')}</Button>;
}

function NoConversation({ thread }: { thread: ThreadDetail }) {
  const { t } = useTranslation('workspace');
  if (thread.conversationList.length > 0) {
    return <EmptyState title={t('thread.noActive')} description={t('thread.noActiveHint')} />;
  }
  return <EmptyState title={t('thread.noConversations')} action={<OpenTaskButton thread={thread} />} />;
}

function Thread({ threadId, sessionId, isVisible, onSelectSession, onTitle, onClose, open, setDirty, setWatched }: ThreadViewProps) {
  const { t } = useTranslation('workspace');
  const idPrefix = useId();
  // Asked for as search does: the request finds the conversation's thread, this one or another.
  const { openChat } = useCrossProjectNavigation();
  const detail = useThreadDetail(threadId);
  const shown = useShownConversation(detail, sessionId, onSelectSession);
  const { data, error, refresh } = detail;
  const readOnly = useIsReadOnly();
  const compose = useThreadCompose(data, sessionId, readOnly);
  const archive = useThreadArchive(refresh);
  const addRef = useRef<HTMLButtonElement>(null);
  const tabs = useThreadTabs(threadId, { open, setDirty, setWatched });
  useEffect(() => {
    if (data) onTitle(data.title);
    // The callback is made anew at every render; the name is what changes.
  }, [data?.title]);

  const gone = error?.code === 'thread_not_found';
  const closeButton = <Button size="sm" onClick={onClose}>{t('frame.next.tabs.closeTab')}</Button>;
  const notFound = <EmptyState title={t('thread.notFound')} action={closeButton} />;
  // Also over what was read before: the thread is gone. What was opened beside its conversations is not taken with it.
  if (gone && !(data && tabs.items.length > 1)) return notFound;
  const retry = <Button size="sm" onClick={detail.refresh}>{t('chat:retry')}</Button>;
  if (!data) {
    return error
      ? <div role="alert"><EmptyState title={t('thread.loadFailed')} description={error.error} action={retry} /></div>
      : <LoadingState />;
  }
  const archived = data.archivedAt !== null;
  const hasConversations = data.conversationList.length > 0;
  // While the form is in front, no conversation is.
  const selected = compose.front ? null : shown;
  const archivedBar = archived
    ? (onScreen: boolean) => <ThreadArchivedBar shown={onScreen} busy={archive.busy !== null} onRestore={() => void archive.unarchive(threadId)} />
    : undefined;
  const select = (id: number) => {
    compose.hide();
    onSelectSession(id);
  };
  const cancel = () => {
    compose.close();
    // Once the form is gone.
    requestAnimationFrame(() => addRef.current?.focus());
  };

  const openRight = (id: number) => {
    const { projectId, title } = data.conversationList.find((c) => c.id === id)!;
    tabs.open('chat', { projectId, sessionId: id }, title, 'right');
  };

  const chat = (chatVisible: boolean) => gone ? notFound : (
    <div className="thread-view">
      {hasConversations && (
        <ConversationTabs
          conversations={data.conversationList}
          selected={selected}
          onSelect={select}
          idPrefix={idPrefix}
          add={archived || readOnly ? undefined : { onAdd: compose.show, active: compose.front, ref: addRef }}
          openRight={{ open: openRight, isPossible: () => tabs.canOpen('right') }}
        />
      )}
      <div className="thread-body">
        <ConversationLayers
          conversations={data.conversationList}
          selected={selected}
          inPlaceOfInput={archivedBar}
          isVisible={chatVisible}
          idPrefix={idPrefix}
          threadTitle={data.title}
          onOpenSession={openChat}
        />
        {selected === null && !compose.front && <NoConversation thread={data} />}
        {selected === undefined && !error && <LoadingState />}
        {/* Hidden rather than taken away: what was written and chosen, and a conversation already made, stay with it. */}
        {compose.open && (
          <div
            ref={compose.ref}
            className="thread-layer thread-compose"
            inert={!compose.front}
            style={compose.front ? undefined : { visibility: 'hidden', pointerEvents: 'none' }}
          >
            {!hasConversations && <div className="thread-compose-task"><OpenTaskButton thread={data} /></div>}
            <ThreadComposer
              thread={data}
              onCreated={(session) => { compose.close(); onSelectSession(session.id); refresh(); }}
              onCancel={hasConversations ? cancel : undefined}
            />
          </div>
        )}
      </div>
      {selected === null && !compose.front && archivedBar?.(chatVisible)}
    </div>
  );

  const activity: ActivityHost = {
    threadId,
    detail,
    open: tabs.open,
    canOpen: tabs.canOpen,
    panelId: (kind, data) => threadPanelId(threadId, kind, data),
    selectConversation: (id) => {
      select(id);
      tabs.select(`conversations:${threadId}`);
    },
  };

  return (
    <div className="thread-view">
      <ThreadHeader
        thread={data}
        shown={selected ?? null}
        archive={archive}
        onChanged={refresh}
        activity={activity}
        isVisible={isVisible}
      />
      <ThreadFailureNotice archive={archive} parent={data.parent} />
      {error && (
        <div className="thread-notice">
          {gone
            ? <Notice tone="warning" role="alert" action={closeButton}>{t('thread.gone')}</Notice>
            : <Notice tone="danger" role="alert" sub={error.error} action={retry}>{t('thread.loadFailed')}</Notice>}
        </div>
      )}
      <ThreadActivityContext.Provider value={activity}>
        <ThreadPanes threadId={threadId} tabs={tabs} isVisible={isVisible} renderChat={chat} />
      </ThreadActivityContext.Provider>
    </div>
  );
}
