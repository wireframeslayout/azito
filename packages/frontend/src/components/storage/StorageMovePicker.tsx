import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FileEntry } from '../files/backend/FilesBackend';
import type { StorageFilesBackend } from '../files/backend/StorageFilesBackend';
import InlineNameInput from '../files/InlineNameInput';
import { PathBreadcrumb } from '../files/PathBreadcrumb';
import { Button, ResponsiveDialog } from '../ui';
import { Icon } from '../ui/Icon';
import { moveBlock } from './storageList';
import { useStorageEntries } from './useStorageEntries';

interface StorageMovePickerProps {
  backend: StorageFilesBackend;
  /** What is being moved. */
  entries: FileEntry[];
  initialPath: string;
  mobile: boolean;
  /** Resolves to the new folder's path, or `null` when it could not be started. */
  onCreateFolder: (path: string) => Promise<string | null>;
  onMove: (path: string) => void;
  onCancel: () => void;
}

/** Walks the folders to choose where the entries go. A place they cannot go to says why. */
export function StorageMovePicker({ backend, entries: moving, initialPath, mobile, onCreateFolder, onMove, onCancel }: StorageMovePickerProps) {
  const { t } = useTranslation('storage');
  const [path, setPath] = useState(initialPath);
  const [creating, setCreating] = useState(false);
  const [makingFolder, setMakingFolder] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  /** Counts the places chosen, so a slow answer does not take the user back from a later one. */
  const visit = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { entries, loading, error, nextCursor, loadMore, refresh } = useStorageEntries(backend, path);
  const folders = entries.filter((entry) => entry.type === 'directory');
  const block = moveBlock(moving, path);
  const title = moving.length === 1 ? t('move.titleOne', { name: moving[0].name }) : t('move.title', { count: moving.length });

  function navigate(next: string) {
    visit.current += 1;
    setPath(next);
    setCreating(false);
    setCreateError(null);
    // The row or step that was pressed goes away with the old list.
    listRef.current?.focus({ preventScroll: true });
  }

  async function createFolder(name: string) {
    const startedAt = visit.current;
    setCreating(false);
    setMakingFolder(true);
    try {
      const created = await onCreateFolder(`${path}${name}/`);
      if (created !== null && visit.current === startedAt) navigate(created);
    } catch (failure) {
      setCreateError(failure instanceof Error ? failure.message : t('list.operationError'));
    } finally { setMakingFolder(false); }
  }

  return (
    <ResponsiveDialog mobile={mobile} title={title} onClose={onCancel} initialFocusRef={cancelRef}>
      <PathBreadcrumb mobile={mobile} path={path} rootLabel={t('list.root')} navigationLabel={t('move.destination')} onNavigate={navigate} />
      <div ref={listRef} tabIndex={-1} className="move-picker-list">
        {creating && <InlineNameInput layout="list" depth={0} initialValue="" kind="directory" siblingNames={entries.map((entry) => entry.name)} onCancel={() => setCreating(false)} onCommit={(name) => void createFolder(name)} />}
        {createError && <div role="alert" className="storage-message is-error">{createError}</div>}
        {error && <div role="alert" className="storage-message is-error">{error} <Button size="sm" type="button" onClick={() => void refresh()}>{t('retry')}</Button></div>}
        {loading && <div role="status" className="storage-message">{t('list.loading')}</div>}
        <ul aria-label={t('move.folders')}>
          {folders.map((folder) => <li key={folder.path}><FolderChoice folder={folder} isMoving={moving.some((entry) => entry.path === folder.path)} onOpen={() => navigate(folder.path)} /></li>)}
        </ul>
        {!loading && !error && !folders.length && !creating && <div className="storage-message">{t('move.noFolders')}</div>}
        {nextCursor && <Button size="sm" variant="ghost" type="button" onClick={() => void loadMore()}>{t('list.loadMore')}</Button>}
      </div>
      <div id="move-picker-reason" className="move-picker-reason" role="status">{makingFolder ? t('move.creating') : block && t(`move.blocked.${block}`)}</div>
      <div className="dialog-actions">
        <Button variant="ghost" type="button" disabled={creating || makingFolder || loading} onClick={() => setCreating(true)}>{t('menu.newFolder')}</Button>
        <Button ref={cancelRef} type="button" onClick={onCancel}>{t('list.cancel')}</Button>
        <Button variant="primary" type="button" disabled={block !== null || loading || makingFolder} aria-describedby="move-picker-reason" onClick={() => onMove(path)}>{t('list.moveHere')}</Button>
      </div>
    </ResponsiveDialog>
  );
}

function FolderChoice({ folder, isMoving, onOpen }: { folder: FileEntry; isMoving: boolean; onOpen: () => void }) {
  const { t } = useTranslation('storage');
  return (
    <button type="button" className="folder-choice row-hover" disabled={isMoving} onClick={onOpen}>
      <Icon name="files" size={16} style={{ color: 'var(--accent)' }} />
      <span className="storage-row-name">{folder.name}</span>
      {isMoving ? <span className="storage-row-meta">{t('move.itself')}</span> : <Icon name="chevron-right" size={14} />}
    </button>
  );
}
