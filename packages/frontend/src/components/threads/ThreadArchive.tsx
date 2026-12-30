import { hubTime } from '../../lib/hubTime';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pressValue } from '../../hooks/usePressGuard';
import type { ThreadSummary } from '../../hooks/useThreads';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { useOpenThread } from '../frame/next/useOpenThread';
import { formatDateTime } from '../storage/entryText';
import { Badge, Button, EmptyState, ListRow, ListRowGroup, LoadingState, Notice, PageContainer, PageHeader } from '../ui';
import ThreadFailureNotice from './ThreadFailureNotice';
import { useArchivedThreads } from './useArchivedThreads';
import { useHeldArchiveRows, type ArchiveRow } from './useHeldArchiveRows';
import { useThreadArchive } from './useThreadArchive';
import './threadArchive.css';

/** The archived threads: each can be opened as it is, or restored. */
export default function ThreadArchive({ isVisible }: { isVisible: boolean }) {
  const { t, i18n } = useTranslation(['workspace', 'common']);
  const { threads, total, loaded, error, loadingMore, moreError, reread, more } = useArchivedThreads(isVisible);
  const archive = useThreadArchive(reread);
  const { allProjects } = useWorkspaceCatalog();
  const openThread = useOpenThread();
  /** The thread "restore" was last pressed on. */
  const [restoring, setRestoring] = useState<number | null>(null);
  /** Those it was pressed on: the rows that leave for it say so. */
  const [restored, setRestored] = useState<ReadonlySet<number>>(new Set());
  const busy = archive.busy !== null;
  // What a press does, asked of the row as it is now: by the button itself, or for it when the click landed elsewhere.
  const act = (what: string, id: number) => {
    if (what === 'more') {
      if (!loadingMore) more();
      return;
    }
    const row = rows.find((candidate) => candidate.thread.id === id);
    if (!row || row.gone) return;
    const { thread } = row;
    if (what === 'open') openThread({ threadId: id, title: thread.title || null });
    else if (what === 'parent') openParent(thread.parentId!);
    else if (!busy) {
      setRestoring(id);
      setRestored((now) => new Set(now).add(id));
      void archive.unarchive(id);
    }
  };
  const { rows, listProps } = useHeldArchiveRows(threads, (pressedKey) => {
    const [what, id] = pressedKey.split('/');
    act(what, Number(id));
  });

  const titleOf = (thread: ThreadSummary) => thread.title || `#${thread.id}`;
  const projectOf = ({ projectId }: ThreadSummary) => (projectId === null
    ? t('frame.next.threads.crossProject')
    : allProjects.find((project) => project.id === projectId)?.name);
  const timeOf = (value: string) => formatDateTime(hubTime(value), i18n.language);
  const openParent = (parentId: number) => openThread({ threadId: parentId, title: threads.find((thread) => thread.id === parentId)?.title ?? null });

  const failedParentId = threads.find((thread) => thread.id === restoring)?.parentId ?? null;
  const failedParent = failedParentId === null
    ? null
    : { id: failedParentId, title: threads.find((thread) => thread.id === failedParentId)?.title ?? null };

  const retry = <Button size="sm" onClick={reread}>{t('common:actions.retry')}</Button>;

  /** A gone row was restored here, by itself or with its parent; or it left the list for another reason. */
  const goneText = ({ thread }: ArchiveRow) => {
    const byUs = restored.has(thread.id) || (thread.archivedWithParent && thread.parentId !== null && restored.has(thread.parentId));
    return t(byUs ? 'threadArchive.restored' : 'threadArchive.gone');
  };

  // Never `disabled`: that would take the focus off the button.
  const actionOf = (row: ArchiveRow) => {
    const { thread, gone } = row;
    const toParent = thread.archivedWithParent && thread.parentId !== null;
    const what = toParent ? 'parent' : 'restore';
    const restoringThis = busy && restoring === thread.id;
    return (
      <Button
        size="sm"
        className="thread-archive-action"
        aria-disabled={gone || (!toParent && busy) || undefined}
        aria-busy={restoringThis || undefined}
        data-press={pressValue(what, `${what}/${thread.id}`, gone)}
        onClick={() => act(what, thread.id)}
      >
        {gone ? goneText(row) : toParent ? t('threadArchive.openParent') : t('thread.restore')}
      </Button>
    );
  };

  return (
    <PageContainer maxWidth={880}>
      <div className="thread-archive">
        <PageHeader title={t('threadArchive.title')} count={loaded ? total : undefined} />
        {!loaded && error === null && <LoadingState />}
        {!loaded && error !== null && <EmptyState title={t('threadArchive.failed')} description={error} action={retry} />}
        {loaded && rows.length === 0 && <EmptyState title={t('threadArchive.empty')} />}
        <div {...listProps} className="thread-archive-list">
          {rows.length > 0 && (
            <ListRowGroup>
              {rows.map((row) => {
                const { thread, gone } = row;
                return (
                  <ListRow
                    key={row.key}
                    title={titleOf(thread)}
                    // The time first, on a line of its own: a narrow screen cuts what comes last.
                    description={(
                      <>
                        <span className="thread-archive-time">{thread.archivedAt && timeOf(thread.archivedAt)}</span>
                        <span className="thread-archive-project">{projectOf(thread)}</span>
                      </>
                    )}
                    chips={thread.archivedWithParent ? <Badge>{t('threadArchive.withParent')}</Badge> : undefined}
                    onClick={() => act('open', thread.id)}
                    buttonProps={{ 'data-press': pressValue('open', `open/${thread.id}`, gone), 'aria-disabled': gone || undefined }}
                    rightActions={actionOf(row)}
                  />
                );
              })}
            </ListRowGroup>
          )}
          {threads.length < total && (
            <div className="thread-archive-more">
              {moreError !== null && <p role="alert">{t('threadArchive.moreFailed', { reason: moreError })}</p>}
              <Button data-press={pressValue('more', 'more/0')} aria-disabled={loadingMore || undefined} onClick={() => act('more', 0)}>
                {loadingMore ? t('common:actions.processing') : t('threadArchive.more')}
              </Button>
            </div>
          )}
        </div>
        {/* Under the list: what appears here moves no row. */}
        <div className="thread-archive-status">
          <ThreadFailureNotice archive={archive} parent={failedParent} />
          {loaded && error !== null && <Notice tone="warning" action={retry}>{t('threadArchive.stale', { reason: error })}</Notice>}
        </div>
      </div>
    </PageContainer>
  );
}
