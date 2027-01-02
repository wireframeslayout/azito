import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useToast } from '../../hooks/useToast';
import { refusalOf } from '../chat/sessionErrors';
import type { ContextMenuItem } from '../ContextMenu';
import { useCloseAfterBack } from '../frame/next/mobile/useCloseAfterBack';
import type { OpenPlace, OpenTab, RemoveThrough } from '../frame/next/tabs/tabTypes';
import { useOpenActions } from '../frame/next/useOpenActions';
import { useOpenThread } from '../frame/next/useOpenThread';
import { MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import { blockedKey } from './batchBlocked';
import SubthreadDialog from './SubthreadDialog';
import { threadErrorText } from './threadErrors';
import type { ThreadDetail } from './threadTypes';
import { useThreadActions } from './useThreadActions';
import WorkflowStartDialog from './workflow/WorkflowStartDialog';
import type { ThreadArchive } from './useThreadArchive';

/** Puts the conversation on screen beside the thread, in a tab of its own. */
export interface ConversationRight {
  open: () => void;
  isPossible: () => boolean;
}

interface ThreadMenuProps {
  thread: ThreadDetail;
  /** The conversation on screen; null when none is. */
  shown: number | null;
  archive: ThreadArchive;
  onChanged: () => void;
  /** Of the conversation on screen, where its heading has no menu of its own. */
  conversationItems: ContextMenuItem[] | null;
  /** Null where the tab of the conversation offers it, or it cannot be offered. */
  openRight: ConversationRight | null;
  /** The thread's own tabs. */
  open: OpenTab<OpenPlace>;
  /** Closes the thread's tab, which a narrow screen has no row to do it in. */
  closeThrough: (through: RemoveThrough) => void;
}

/** The conversation on screen may become the thread's first one when there is another it could be instead. */
function mayBeMain({ conversationList, mainSessionId }: ThreadDetail, shown: number | null): shown is number {
  const open = conversationList.filter((c) => c.archivedAt === null);
  return open.length > 1 && shown !== mainSessionId && open.some((c) => c.id === shown);
}

export default function ThreadMenu({ thread, shown, archive, onChanged, conversationItems, openRight, open, closeThrough }: ThreadMenuProps) {
  const { t } = useTranslation(['workspace', 'chat']);
  const { showToast } = useToast();
  const readOnly = useIsReadOnly();
  const isMobile = useIsMobile();
  const closing = useCloseAfterBack();
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const [creating, setCreating] = useState(false);
  const [startingRun, setStartingRun] = useState(false);
  const { itemsFor, dialog } = useThreadActions({ archive, onChanged });
  const { rename, copyLink, archiving } = itemsFor(thread);
  const { parent } = thread;
  const archived = thread.archivedAt !== null;
  const held = thread.batch?.held === true;

  const makeMain = async (sessionId: number) => {
    const failed = (reason: string) => showToast(t('thread.mainFailed', { reason }), { error: true });
    try {
      const { status, body } = await callApiWithStatus('PATCH /api/threads/:id', { params: { id: String(thread.id) }, body: { mainSessionId: sessionId } });
      if (status === 200) showToast(t('thread.mainChosen'));
      else failed(threadErrorText(t, refusalOf(body) ?? { error: `HTTP ${status}` }));
    } catch (err) {
      failed(err instanceof Error ? err.message : String(err));
    }
    onChanged();
  };

  const changes: ContextMenuItem[] = readOnly || archived ? [] : [
    {
      label: held ? t(blockedKey(thread.batch!.state), { action: t('workflow.start.title') }) : t('workflow.start.title'),
      disabled: held,
      icon: <Icon name="workflow" size={14} />,
      onClick: () => setStartingRun(true),
    },
    // Two levels at most: a subthread has none under it.
    ...(thread.parentId === null ? [{ label: t('thread.newSubthread'), icon: <Icon name="plus" size={14} />, onClick: () => setCreating(true) }] : []),
    ...(mayBeMain(thread, shown) ? [{ label: t('thread.makeMain'), onClick: () => void makeMain(shown) }] : []),
  ];

  const beside: ContextMenuItem[] = openRight ? [{
    label: t('thread.openRight'),
    icon: <Icon name="split-h" size={14} />,
    disabled: !openRight.isPossible(),
    title: openRight.isPossible() ? undefined : t('frame.next.tabs.noRoom'),
    onClick: openRight.open,
  }] : [];

  return (
    <>
      <MenuButton
        label={t('thread.menu')}
        className="icon-btn toolbar-btn thread-menu"
        asSheet={isMobile}
        items={[
          ...(rename ? [rename] : []),
          ...beside,
          ...changes,
          ...(readOnly ? [] : [{ label: t('thread.actions'), icon: <Icon name="circle-check" size={14} />, onClick: () => openActions({ threadId: thread.id }) }]),
          copyLink,
          ...(isMobile ? [{ label: t('frame.next.tabs.closeTab'), icon: <Icon name="close" size={14} />, onClick: () => closeThrough(closing.toList) }] : []),
          ...(parent ? [{ label: t('thread.openParent'), icon: <Icon name="arrow-up" size={14} />, onClick: () => openThread({ threadId: parent.id, title: parent.title }) }] : []),
          ...(archiving ? [{ label: '', separator: true, onClick: () => {} }, archiving] : []),
          ...(conversationItems?.length ? [{ label: '', separator: true, onClick: () => {} }, ...conversationItems] : []),
        ]}
      >
        <Icon name="more" size={16} />
      </MenuButton>
      {dialog}
      {startingRun && <WorkflowStartDialog thread={thread} open={open} place="here" onClose={() => setStartingRun(false)} />}
      {creating && (
        <SubthreadDialog
          parent={thread}
          onClose={() => setCreating(false)}
          onCreated={(made) => { setCreating(false); onChanged(); openThread({ threadId: made.id, title: made.title }); }}
        />
      )}
    </>
  );
}
