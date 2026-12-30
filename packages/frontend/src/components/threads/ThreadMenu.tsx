import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useToast } from '../../hooks/useToast';
import { refusalOf } from '../chat/sessionErrors';
import type { ContextMenuItem } from '../ContextMenu';
import { useOpenActions } from '../frame/next/useOpenActions';
import { useOpenThread } from '../frame/next/useOpenThread';
import { MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import SubthreadDialog from './SubthreadDialog';
import { threadErrorText } from './threadErrors';
import type { ThreadDetail } from './threadTypes';
import { useThreadActions } from './useThreadActions';
import type { ThreadArchive } from './useThreadArchive';

interface ThreadMenuProps {
  thread: ThreadDetail;
  /** The conversation on screen; null when none is. */
  shown: number | null;
  archive: ThreadArchive;
  onChanged: () => void;
  /** Of the conversation on screen, where its heading has no menu of its own. */
  conversationItems: ContextMenuItem[] | null;
}

/** The conversation on screen may become the thread's first one when there is another it could be instead. */
function mayBeMain({ conversationList, mainSessionId }: ThreadDetail, shown: number | null): shown is number {
  const open = conversationList.filter((c) => c.archivedAt === null);
  return open.length > 1 && shown !== mainSessionId && open.some((c) => c.id === shown);
}

export default function ThreadMenu({ thread, shown, archive, onChanged, conversationItems }: ThreadMenuProps) {
  const { t } = useTranslation(['workspace', 'chat']);
  const { showToast } = useToast();
  const readOnly = useIsReadOnly();
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const [creating, setCreating] = useState(false);
  const { itemsFor, dialog } = useThreadActions({ archive, onChanged });
  const { rename, copyLink, archiving } = itemsFor(thread);
  const { parent } = thread;
  const archived = thread.archivedAt !== null;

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
    // Two levels at most: a subthread has none under it.
    ...(thread.parentId === null ? [{ label: t('thread.newSubthread'), onClick: () => setCreating(true) }] : []),
    ...(mayBeMain(thread, shown) ? [{ label: t('thread.makeMain'), onClick: () => void makeMain(shown) }] : []),
  ];

  return (
    <>
      <MenuButton
        label={t('thread.menu')}
        className="icon-btn toolbar-btn thread-menu"
        items={[
          ...(rename ? [rename] : []),
          ...changes,
          ...(readOnly ? [] : [{ label: t('thread.actions'), onClick: () => openActions({ threadId: thread.id }) }]),
          copyLink,
          ...(parent ? [{ label: t('thread.openParent'), onClick: () => openThread({ threadId: parent.id, title: parent.title }) }] : []),
          ...(archiving ? [{ label: '', separator: true, onClick: () => {} }, archiving] : []),
          ...(conversationItems?.length ? [{ label: '', separator: true, onClick: () => {} }, ...conversationItems] : []),
        ]}
      >
        <Icon name="more" size={16} />
      </MenuButton>
      {dialog}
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
