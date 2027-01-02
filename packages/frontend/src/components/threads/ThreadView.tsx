import type { ListKind } from '../actions/listModel';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useWorkspaceTargets } from '../../hooks/useWorkspaceTargets';
import type { ContextMenuItem } from '../ContextMenu';
import { useCloseAfterBack } from '../frame/next/mobile/useCloseAfterBack';
import type { RemoveThrough } from '../frame/next/tabs/tabTypes';
import ReadScopeGate from '../ReadScopeGate';
import { ShownCardsContext } from '../chat/requests/shownCards';
import AutomationBar from '../automations/AutomationBar';
import FireList from '../automations/fires/FireList';
import { useThreadAutomation } from '../automations/useThreadAutomation';
import { ThreadActivityContext, type ActivityHost } from './activity/threadActivityContext';
import BatchOwnerNotice from './BatchOwnerNotice';
import { Button, EmptyState, LoadingState, Notice } from '../ui';
import ConversationLayers from './ConversationLayers';
import ConversationTabs from './ConversationTabs';
import { conversationPanelId, conversationTabId } from './domIds';
import { PLUS_ITEMS } from './plusItems';
import PlusMenu from './PlusMenu';
import ThreadArchivedBar from './ThreadArchivedBar';
import ThreadComposer from './ThreadComposer';
import { firstDraftKey } from './threadDrafts';
import { useConversationMade } from './useConversationMade';
import ThreadFailureNotice from './ThreadFailureNotice';
import ThreadHeader from './ThreadHeader';
import { threadRows } from './threadRows';
import ThreadPanes from './ThreadPanes';
import type { ThreadDetail } from './threadTypes';
import { useShownConversation } from './useShownConversation';
import { useOfferedActions } from './useOfferedActions';
import { useShownActions } from './useShownActions';
import { useShownCards } from './useShownCards';
import { useShownRun } from './useShownRun';
import { ThreadMarksContext } from '../chat/marks/threadMarksContext';
import { useThreadMarks } from './useThreadMarks';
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
  /** A run asked for with the tab: its tab inside the thread is brought to the front. */
  showRun?: number;
  /** What waits, of one kind, to be brought to the front; `onActionsShown` then lets the ask go. */
  showActions?: ListKind;
  onActionsShown?: () => void;
  onRunShown?: () => void;
  isVisible: boolean;
  /** `undefined`: the thread has none to show, and the tab keeps none. */
  onSelectSession: (sessionId: number | undefined) => void;
  onTitle: (title: string) => void;
  onClose: () => void;
  /** Told when the thread's heading is drawn, which has the "back" of a narrow screen. */
  setHidesRow: (hides: boolean) => void;
  /** As `onClose`, the removing being done by `through` (see `TabBodyProps`). */
  closeThrough: (through: RemoveThrough) => void;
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
  if (projectId === null || !run || run.engine === 'steps' || !onOpenTask) return null;
  return <Button size="sm" onClick={() => onOpenTask(id, projectId)}>{t('frame.openElsewhere.open')}</Button>;
}

function NoConversation({ thread, onOpenRun }: { thread: ThreadDetail; onOpenRun: () => void }) {
  const { t } = useTranslation('workspace');
  if (thread.conversationList.length > 0) {
    return <EmptyState title={t('thread.noActive')} description={t('thread.noActiveHint')} />;
  }
  return (
    <EmptyState
      title={t('thread.noConversations')}
      action={thread.run?.engine === 'steps'
        ? <Button size="sm" onClick={onOpenRun}>{t('workflow.run.open')}</Button>
        : <OpenTaskButton thread={thread} />}
    />
  );
}

function Thread({ threadId, sessionId, showRun, onRunShown, showActions, onActionsShown, isVisible, onSelectSession, onTitle, onClose, open, setDirty, setWatched, setHidesRow, closeThrough }: ThreadViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const { t } = useTranslation('workspace');
  const idPrefix = useId();
  // Asked for as search does: the request finds the conversation's thread, this one or another.
  const { openChat } = useCrossProjectNavigation();
  const detail = useThreadDetail(threadId);
  const shown = useShownConversation(detail, sessionId, onSelectSession);
  const { data, error, refresh } = detail;
  const readOnly = useIsReadOnly();
  const automation = useThreadAutomation(threadId, data?.hasAutomation === true, isVisible);
  const compose = useThreadCompose(data, sessionId, readOnly);
  const archive = useThreadArchive(refresh);
  const tabs = useThreadTabs(threadId, { open, setDirty, setWatched });
  const made = useConversationMade(isVisible);
  const narrow = useIsMobile();
  const closing = useCloseAfterBack();
  const [buttons, setButtons] = useState<HTMLSpanElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [conversationItems, setMenuItems] = useState<ContextMenuItem[] | null>(null);
  const headerSlot = useMemo(() => (narrow ? { buttons, menu: menuRef, setMenuItems } : null), [narrow, buttons]);
  const gone = error?.code === 'thread_not_found';
  const archived = data?.archivedAt != null;
  const canAdd = !!data && !archived && !readOnly && !gone;
  const rows = data && threadRows({
    narrow,
    conversations: data.conversationList.length,
    archivedConversations: data.conversationList.filter((c) => c.archivedAt !== null).length,
    innerTabs: tabs.items.length,
    canAdd,
  });
  useShownRun({ thread: data, tabs, sessionId, showRun, onRunShown, isVisible });
  const marks = useThreadMarks({ threadId, isVisible, readOnly, archived, tabs });
  useShownActions({ threadId, isRead: !!data, tabs, showActions, onActionsShown });
  const cards = useShownCards();
  useOfferedActions({ threadId, tabs, conversation: compose.front ? null : shown, cards, isReady: !!data && isVisible && !gone, root });
  // The header has "back". Before it is drawn, and where the thread cannot be shown, a narrow screen draws a bar with it.
  const hidesRow = !!data && !(gone && tabs.items.length <= 1);
  useEffect(() => {
    setHidesRow(hidesRow);
    return () => setHidesRow(false);
    // The callback is made anew at every render.
  }, [hidesRow]);
  useEffect(() => {
    if (data) onTitle(data.title);
    // The callback is made anew at every render; the name is what changes.
  }, [data?.title]);

  const closeButton = <Button size="sm" onClick={narrow ? () => closeThrough(closing.toList) : onClose}>{t('frame.next.tabs.closeTab')}</Button>;
  const notFound = <EmptyState title={t('thread.notFound')} action={closeButton} />;
  // Also over what was read before: the thread is gone. What was opened beside its conversations is not taken with it.
  if (gone && !(data && tabs.items.length > 1)) return notFound;
  const retry = <Button size="sm" onClick={detail.refresh}>{t('chat:retry')}</Button>;
  if (!data) {
    return error
      ? <div role="alert"><EmptyState title={t('thread.loadFailed')} description={error.error} action={retry} /></div>
      : <LoadingState />;
  }
  const hasConversations = data.conversationList.length > 0;
  const { conversationRow, plus: plusAt } = rows!;
  // The conversations' tab cannot be closed: with another there is a row of tabs, and "+" is at its end.
  const hasRow = tabs.items.length > 1;
  const plus = plusAt && <PlusMenu items={PLUS_ITEMS} thread={data} open={tabs.open} canOpen={tabs.canOpen} isNarrow={false} className="icon-btn toolbar-btn thread-menu" />;
  // While the form is in front, no conversation is.
  const selected = compose.front ? null : shown;
  const archivedBar = archived
    ? (onScreen: boolean) => <ThreadArchivedBar shown={onScreen} busy={archive.busy !== null} onRestore={() => void archive.unarchive(threadId)} />
    : undefined;
  const select = (id: number) => {
    compose.close();
    onSelectSession(id);
  };
  const cancel = () => {
    compose.close();
    // Once the form is gone.
    requestAnimationFrame(() => shown && document.getElementById(conversationRow ? conversationTabId(idPrefix, shown) : conversationPanelId(idPrefix, shown))?.focus());
  };

  const openRight = (id: number) => {
    const { projectId, title } = data.conversationList.find((c) => c.id === id)!;
    tabs.open('chat', { projectId, sessionId: id }, title, 'right');
  };

  const chat = (chatVisible: boolean) => gone ? notFound : (
    <div className="thread-view">
      {conversationRow && (
        <ConversationTabs
          conversations={data.conversationList}
          selected={selected}
          onSelect={select}
          idPrefix={idPrefix}
          trailing={plusAt === 'conversations' ? plus : undefined}
          // One conversation, and not an archived one: the menu of the archived ones is in the row.
          hiddenWhenNarrow={hasRow && data.conversationList.length === 1 && data.conversationList[0].archivedAt === null}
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
          hasRow={conversationRow}
          headerSlot={headerSlot}
        />
        {selected === null && !compose.front && (automation.automation && data.conversationList.length === 0
          ? <FireList automation={automation.automation} isVisible={chatVisible} open={tabs.open} />
          : <NoConversation thread={data} onOpenRun={() => tabs.open('workflow', { threadId })} />)}
        {selected === undefined && !error && <LoadingState />}
        {compose.front && (
          <div ref={compose.ref} className="thread-layer thread-compose">
            {!hasConversations && <div className="thread-compose-task"><OpenTaskButton thread={data} /></div>}
            <ThreadComposer
              thread={data}
              draftKey={firstDraftKey(data.id)}
              onCreated={(session) => void made(data, session.id, () => { compose.close(); onSelectSession(session.id); refresh(); })}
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
    <div className="thread-view" ref={root} tabIndex={-1}>
      <ThreadHeader
        thread={data}
        shown={selected ?? null}
        archive={archive}
        onChanged={refresh}
        activity={activity}
        isVisible={isVisible}
        menuRef={menuRef}
        conversationItems={conversationItems}
        plus={plusAt === 'header' ? plus : null}
        closeThrough={closeThrough}
      />
      <ThreadFailureNotice archive={archive} parent={data.parent} />
      {data.batch?.held && data.parent && (
        <BatchOwnerNotice threadId={threadId} parent={data.parent} batch={data.batch} isVisible={isVisible} />
      )}
      <AutomationBar
        state={automation}
        open={open}
        onDeleted={() => root.current?.focus()}
        onShowFires={hasConversations ? () => tabs.open('automation-fires', { threadId }) : undefined}
      />
      {error && (
        <div className="thread-notice">
          {gone
            ? <Notice tone="warning" role="alert" action={closeButton}>{t('thread.gone')}</Notice>
            : <Notice tone="danger" role="alert" sub={error.error} action={retry}>{t('thread.loadFailed')}</Notice>}
        </div>
      )}
      <ThreadActivityContext.Provider value={activity}>
      <ThreadMarksContext.Provider value={marks}>
        <ShownCardsContext.Provider value={cards.report}>
          <ThreadPanes thread={data} gone={gone} refresh={refresh} tabs={tabs} isVisible={isVisible} canAdd={canAdd} renderChat={chat} buttonsRef={setButtons} />
        </ShownCardsContext.Provider>
      </ThreadMarksContext.Provider>
      </ThreadActivityContext.Provider>
    </div>
  );
}
