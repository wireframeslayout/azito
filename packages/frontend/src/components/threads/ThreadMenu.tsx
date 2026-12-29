import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useToast } from '../../hooks/useToast';
import { paths } from '../../paths';
import { refusalOf } from '../chat/sessionErrors';
import type { ContextMenuItem } from '../ContextMenu';
import { useOpenActions } from '../frame/next/useOpenActions';
import { useOpenThread } from '../frame/next/useOpenThread';
import { copyText } from '../storage/storageFiles';
import { MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import RenameThreadDialog from './RenameThreadDialog';
import SubthreadDialog from './SubthreadDialog';
import { threadErrorText } from './threadErrors';
import type { ThreadDetail } from './threadTypes';
import type { ThreadArchive } from './useThreadArchive';

interface ThreadMenuProps {
  thread: ThreadDetail;
  /** The conversation on screen; null when none is. */
  shown: number | null;
  archive: ThreadArchive;
  onChanged: () => void;
}

/** The conversation on screen may become the thread's first one when there is another it could be instead. */
function mayBeMain({ conversationList, mainSessionId }: ThreadDetail, shown: number | null): shown is number {
  const open = conversationList.filter((c) => c.archivedAt === null);
  return open.length > 1 && shown !== mainSessionId && open.some((c) => c.id === shown);
}

export default function ThreadMenu({ thread, shown, archive, onChanged }: ThreadMenuProps) {
  const { t } = useTranslation(['workspace', 'chat']);
  const { showToast } = useToast();
  const readOnly = useIsReadOnly();
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const [dialog, setDialog] = useState<'rename' | 'subthread' | null>(null);
  const { parent } = thread;
  const archived = thread.archivedAt !== null;

  const copyLink = () => {
    void copyText(`${window.location.origin}${paths.root()}?thread=${thread.id}`).then(
      () => showToast(t('thread.linkCopied')),
      (err: unknown) => showToast(t('thread.copyFailed', { reason: err instanceof Error ? err.message : String(err) }), { error: true }),
    );
  };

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
    { label: t('thread.rename'), onClick: () => setDialog('rename') },
    // Two levels at most: a subthread has none under it.
    ...(thread.parentId === null ? [{ label: t('thread.newSubthread'), onClick: () => setDialog('subthread') }] : []),
    ...(mayBeMain(thread, shown) ? [{ label: t('thread.makeMain'), onClick: () => void makeMain(shown) }] : []),
  ];
  const archiving: ContextMenuItem[] = readOnly ? [] : [
    { label: '', separator: true, onClick: () => {} },
    archived
      ? { label: t('thread.restore'), disabled: archive.busy !== null, onClick: () => void archive.unarchive(thread.id) }
      : { label: t('thread.archive'), disabled: archive.busy !== null, onClick: () => void archive.archive(thread.id) },
  ];

  return (
    <>
      <MenuButton
        label={t('thread.menu')}
        className="icon-btn toolbar-btn thread-menu"
        items={[
          ...changes,
          ...(readOnly ? [] : [{ label: t('thread.actions'), onClick: () => openActions({ threadId: thread.id }) }]),
          { label: t('thread.copyLink'), onClick: copyLink },
          ...(parent ? [{ label: t('thread.openParent'), onClick: () => openThread({ threadId: parent.id, title: parent.title }) }] : []),
          ...archiving,
        ]}
      >
        <Icon name="more" size={16} />
      </MenuButton>
      {dialog === 'rename' && (
        <RenameThreadDialog
          threadId={thread.id}
          title={thread.title}
          onClose={() => setDialog(null)}
          onRenamed={() => { setDialog(null); onChanged(); }}
        />
      )}
      {dialog === 'subthread' && (
        <SubthreadDialog
          parent={thread}
          onClose={() => setDialog(null)}
          onCreated={(made) => { setDialog(null); onChanged(); openThread({ threadId: made.id, title: made.title }); }}
        />
      )}
    </>
  );
}
