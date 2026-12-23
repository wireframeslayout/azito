import { useTranslation } from 'react-i18next';
import { Button, CompactState } from '../ui';

const SKELETON_WIDTHS = ['35%', '50%', '45%', '62%', '55%', '40%'];

interface StorageListNoticesProps {
  loading: boolean;
  error: string | null;
  isEmpty: boolean;
  filter: string;
  hasMore: boolean;
  loadingMore: boolean;
  sentinelRef: (node: HTMLElement | null) => void;
  /** Files can be dropped here (not on a phone). */
  canDrop: boolean;
  /** Something is being changed: nothing else can be started. */
  busy: boolean;
  onRetry: () => void;
  onLoadMore: () => void;
  onClearFilter: () => void;
  onUpload: () => void;
  onCreateFolder: () => void;
}

/** What stands in for rows, or follows them: loading, an error, nothing here, nothing found, more to load. */
export function StorageListNotices({ loading, error, isEmpty, filter, hasMore, loadingMore, sentinelRef, canDrop, busy, onRetry, onLoadMore, onClearFilter, onUpload, onCreateFolder }: StorageListNoticesProps) {
  const { t } = useTranslation('storage');
  const { t: common } = useTranslation('common');
  const isSettled = !loading && !error && isEmpty;
  return <>
    {loading && <StorageListSkeleton />}
    {error && <div role="alert"><CompactState icon="warning" tone="danger" title={t('list.loadError')} description={error} action={<Button size="sm" type="button" onClick={onRetry}>{t('list.reload')}</Button>} /></div>}
    {isSettled && filter && <CompactState icon="search" title={t('list.noMatch', { filter })} description={t('list.noMatchHint')} action={<Button size="sm" type="button" onClick={onClearFilter}>{common('actions.clearFilter')}</Button>} />}
    {isSettled && !filter && !hasMore && <CompactState icon="files" title={t('list.empty')} description={canDrop ? t('list.emptyHint') : undefined}
      action={<><Button size="sm" variant="primary" type="button" disabled={busy} onClick={onUpload}>{t('toolbar.upload')}</Button><Button size="sm" type="button" disabled={busy} onClick={onCreateFolder}>{t('menu.newFolder')}</Button></>} />}
    {hasMore && !error && <div ref={sentinelRef} className="storage-more">
      {filter && <span>{t('list.moreAvailable')}</span>}
      <Button size="sm" variant="ghost" type="button" loading={loadingMore} loadingLabel={t('list.loading')} onClick={onLoadMore}>{t('list.loadMore')}</Button>
    </div>}
  </>;
}

function StorageListSkeleton() {
  const { t } = useTranslation('storage');
  return <div role="status">
    <span className="sr-only">{t('list.loading')}</span>
    {SKELETON_WIDTHS.map((width) => <div key={width} className="storage-skeleton" aria-hidden="true"><span /><span style={{ width }} /><span /></div>)}
  </div>;
}
