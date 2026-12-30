import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ThreadSummary } from '../../hooks/useThreads';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { useOpenThread } from '../frame/next/useOpenThread';
import { formatDateTime } from '../storage/entryText';
import { Badge, Button, EmptyState, ListRow, ListRowGroup, LoadingState, Notice, PageContainer, PageHeader } from '../ui';
import ThreadFailureNotice from './ThreadFailureNotice';
import { useArchivedThreads } from './useArchivedThreads';
import { useThreadArchive } from './useThreadArchive';
import './threadArchive.css';

/** The archived threads: each can be opened as it is, or restored. */
export default function ThreadArchive({ isVisible }: { isVisible: boolean }) {
  const { t, i18n } = useTranslation(['workspace', 'common']);
  const { threads, total, loaded, error, loadingMore, moreError, reread, more } = useArchivedThreads(isVisible);
  const archive = useThreadArchive(reread);
  const { allProjects } = useWorkspaceCatalog();
  const openThread = useOpenThread();
  /** The row "restore" was last pressed on, and its place. */
  const [restoring, setRestoring] = useState<{ id: number; index: number } | null>(null);
  const focusOwed = useRef(false);
  const page = useRef<HTMLDivElement>(null);
  const busy = archive.busy !== null;

  // The pressed button was disabled and then taken away with its row: the focus goes to the row now in that place.
  useEffect(() => {
    if (!focusOwed.current || !restoring || busy) return;
    // A read in between may have moved it: a row that stayed is found by its thread.
    const now = threads.findIndex((thread) => thread.id === restoring.id);
    if (now >= 0 && !archive.failure) return;
    focusOwed.current = false;
    if (document.activeElement !== document.body) return;
    const rows = page.current!.querySelectorAll('li');
    const target = now >= 0
      ? rows[now]?.querySelector<HTMLButtonElement>('button.btn')
      : rows[Math.min(restoring.index, rows.length - 1)]?.querySelector('button');
    (target ?? page.current!).focus();
  }, [threads, busy, restoring, archive.failure]);

  const restore = (id: number, index: number) => {
    setRestoring({ id, index });
    focusOwed.current = true;
    void archive.unarchive(id);
  };

  const titleOf = (thread: ThreadSummary) => thread.title || `#${thread.id}`;
  const projectOf = ({ projectId }: ThreadSummary) => (projectId === null
    ? t('frame.next.threads.crossProject')
    : allProjects.find((project) => project.id === projectId)?.name);
  const timeOf = (value: string) => formatDateTime(`${value.replace(' ', 'T')}Z`, i18n.language);
  const openParent = (parentId: number) => openThread({ threadId: parentId, title: threads.find((thread) => thread.id === parentId)?.title ?? null });

  const failedParentId = threads.find((thread) => thread.id === restoring?.id)?.parentId ?? null;
  const failedParent = failedParentId === null
    ? null
    : { id: failedParentId, title: threads.find((thread) => thread.id === failedParentId)?.title ?? null };

  const retry = <Button size="sm" onClick={reread}>{t('common:actions.retry')}</Button>;

  return (
    <PageContainer maxWidth={880}>
      <div ref={page} className="thread-archive" tabIndex={-1}>
        <PageHeader title={t('threadArchive.title')} count={loaded ? total : undefined} />
        <div className="thread-archive-status">
          <ThreadFailureNotice archive={archive} parent={failedParent} />
          {loaded && error !== null && <Notice tone="warning" action={retry}>{t('threadArchive.stale', { reason: error })}</Notice>}
        </div>
        {!loaded && error === null && <LoadingState />}
        {!loaded && error !== null && <EmptyState title={t('threadArchive.failed')} description={error} action={retry} />}
        {loaded && threads.length === 0 && <EmptyState title={t('threadArchive.empty')} />}
        {threads.length > 0 && (
          <ListRowGroup>
            {threads.map((thread, index) => (
              <ListRow
                key={thread.id}
                title={titleOf(thread)}
                description={[projectOf(thread), thread.archivedAt && timeOf(thread.archivedAt)].filter(Boolean).join(' · ')}
                chips={thread.archivedWithParent ? <Badge>{t('threadArchive.withParent')}</Badge> : undefined}
                onClick={() => openThread({ threadId: thread.id, title: thread.title || null })}
                rightActions={thread.archivedWithParent && thread.parentId !== null ? (
                  <Button size="sm" onClick={() => openParent(thread.parentId!)}>{t('threadArchive.openParent')}</Button>
                ) : (
                  <Button size="sm" disabled={busy} loading={busy && restoring?.id === thread.id} onClick={() => restore(thread.id, index)}>
                    {t('thread.restore')}
                  </Button>
                )}
              />
            ))}
          </ListRowGroup>
        )}
        {threads.length < total && (
          <div className="thread-archive-more">
            {moreError !== null && <p role="alert">{t('threadArchive.moreFailed', { reason: moreError })}</p>}
            <Button onClick={more} loading={loadingMore}>{t('threadArchive.more')}</Button>
          </div>
        )}
      </div>
    </PageContainer>
  );
}
