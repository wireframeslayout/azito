import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useToast } from '../../hooks/useToast';
import { paths } from '../../paths';
import type { ContextMenuItem } from '../ContextMenu';
import { copyText } from '../storage/storageFiles';
import { Icon } from '../ui/Icon';
import { blockedKey, type BatchState } from './batchBlocked';
import RenameThreadDialog from './RenameThreadDialog';
import type { ThreadArchive } from './useThreadArchive';

export interface ThreadActionTarget {
  id: number;
  title: string;
  archivedAt: string | null;
  /** A sub-thread a batch holds cannot be archived. */
  batch: { held: boolean; state: BatchState } | null;
}

export interface ThreadActionItems {
  /** Null where it is not offered: a `read` device, an archived thread. */
  rename: ContextMenuItem | null;
  copyLink: ContextMenuItem;
  /** Archives, or restores an archived one; null on a `read` device. */
  archiving: ContextMenuItem | null;
}

/** What the menus of a thread (its header's, its row's) do alike. `dialog` is to be drawn outside what may go away. */
export function useThreadActions({ archive, onChanged }: { archive: ThreadArchive; onChanged: () => void }): {
  itemsFor: (thread: ThreadActionTarget) => ThreadActionItems;
  dialog: ReactNode;
} {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const readOnly = useIsReadOnly();
  const [renaming, setRenaming] = useState<{ id: number; title: string } | null>(null);

  const copyLink = (id: number) => {
    void copyText(`${window.location.origin}${paths.root()}?thread=${id}`).then(
      () => showToast(t('thread.linkCopied')),
      (err: unknown) => showToast(t('thread.copyFailed', { reason: err instanceof Error ? err.message : String(err) }), { error: true }),
    );
  };

  const itemsFor = ({ id, title, archivedAt, batch }: ThreadActionTarget): ThreadActionItems => {
    const archived = archivedAt !== null;
    const held = !archived && batch?.held === true;
    const archiveLabel = t(archived ? 'thread.restore' : 'thread.archive');
    return {
      rename: readOnly || archived ? null : { label: t('thread.rename'), icon: <Icon name="edit" size={14} />, onClick: () => setRenaming({ id, title }) },
      copyLink: { label: t('thread.copyLink'), icon: <Icon name="link" size={14} />, onClick: () => copyLink(id) },
      archiving: readOnly ? null : {
        label: held ? t(blockedKey(batch.state), { action: archiveLabel }) : archiveLabel,
        // No picture says "restore".
        icon: archived ? undefined : <Icon name="archive" size={14} />,
        disabled: held || archive.busy !== null,
        onClick: () => void (archived ? archive.unarchive(id) : archive.archive(id)),
      },
    };
  };

  return {
    itemsFor,
    dialog: renaming && (
      <RenameThreadDialog
        threadId={renaming.id}
        title={renaming.title}
        onClose={() => setRenaming(null)}
        onRenamed={() => { setRenaming(null); onChanged(); }}
      />
    ),
  };
}
