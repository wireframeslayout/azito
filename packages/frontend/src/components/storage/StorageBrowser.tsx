import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useToast } from '../../hooks/useToast';
import type { StoredFile } from '../StoragePanel';
import type { FileEntry } from '../files/backend/FilesBackend';
import { StorageFilesBackend } from '../files/backend/StorageFilesBackend';
import InlineNameInput from '../files/InlineNameInput';
import { PathBreadcrumb } from '../files/PathBreadcrumb';
import { FilterField } from '../ui';
import { Icon } from '../ui/Icon';
import { collectStorageDrop, type StorageDropItem } from './storageDrop';
import { StorageEntryList, type FocusRequest } from './StorageEntryList';
import { storageRawPath } from './storageFiles';
import { StorageInfoDialog } from './StorageInfoDialog';
import { arrangeEntries, parentPath, untakenName, type StorageSort } from './storageList';
import { StorageListNotices } from './StorageListNotices';
import type { StorageEntryActions, StorageFolderActions } from './storageMenuItems';
import { StorageMovePicker } from './StorageMovePicker';
import { StoragePanelHeader, StorageUsageText } from './StoragePanelHeader';
import { StorageSelectionBar } from './StorageSelectionBar';
import { StorageToolbar } from './StorageToolbar';
import { useUploadPickers } from './StorageUploadInputs';
import { StorageUploadStatus } from './StorageUploadStatus';
import { useLoadMoreSentinel } from './useLoadMoreSentinel';
import { useStorageDragMove } from './useStorageDragMove';
import { useStorageEntries } from './useStorageEntries';
import { useStorageMenus } from './useStorageMenus';
import { useStorageOperations } from './useStorageOperations';
import { useStorageSelection } from './useStorageSelection';
import { useStorageUpload } from './useStorageUpload';
import { useStorageUsage } from './useStorageUsage';

interface StorageBrowserProps {
  projectId: number;
  onFilePreview?: (file: StoredFile) => void;
  activeTabId?: string | null;
}

type Editing = { kind: 'rename'; path: string } | { kind: 'create'; type: 'file' | 'directory' } | null;
type Dialog = { kind: 'move'; entries: FileEntry[] } | { kind: 'info'; entry: FileEntry } | null;

function lastName(folderPath: string): string {
  return folderPath.slice(folderPath.lastIndexOf('/', folderPath.length - 2) + 1, -1);
}

/** Puts the storage parts together: where the list is, what is selected, and which menu, field or dialog is open. */
export function StorageBrowser({ projectId, onFilePreview, activeTabId }: StorageBrowserProps) {
  const { t } = useTranslation('storage');
  const { showToast } = useToast();
  const mobile = useIsMobile();
  const backend = useMemo(() => new StorageFilesBackend(projectId), [projectId]);
  const [path, setPath] = useState('');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<StorageSort>({ key: 'name', direction: 'asc' });
  const [editing, setEditing] = useState<Editing>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [revision, setRevision] = useState(0);
  const [focusRequest, setFocusRequest] = useState<FocusRequest>(null);

  const list = useStorageEntries(backend, path);
  const visible = arrangeEntries(list.entries, filter, sort);
  const selection = useStorageSelection(visible);
  const usage = useStorageUsage(backend, !list.loading, revision);
  const operations = useStorageOperations({ projectId, backend, reload, onDone: setAnnouncement });
  const upload = useStorageUpload({ projectId, backend, setBusy: operations.setBusy, reload });
  const { busy } = operations;
  const pickers = useUploadPickers((items, destination) => startUpload(Promise.resolve(items), destination));
  const drag = useStorageDragMove({
    enabled: !mobile,
    currentPath: path,
    countLabel: (count) => t('selection.items', { count }),
    onMove: (entries, destination) => void move(entries, destination),
    onDropFiles: (transfer, destination) => { if (busy) showToast(t('list.busy')); else startUpload(collectStorageDrop(transfer), destination); },
  });
  const sentinelRef = useLoadMoreSentinel(list.nextCursor !== null && !list.error, list.loadMore);

  /** The list focuses this row once it is there and nothing is running. */
  function requestFocus(row: string | null) { setFocusRequest({ path: row }); }

  async function reload() {
    const entries = await list.refresh();
    if (entries) selection.retain(entries);
    setRevision((value) => value + 1);
  }

  function navigate(next: string, focusPath: string | null = null) {
    if (busy || next === path) return;
    setPath(next);
    setFilter('');
    setEditing(null);
    selection.clear();
    requestFocus(focusPath);
  }

  function leaveSelection() { selection.clear(); setSelectMode(false); }

  function startUpload(items: Promise<StorageDropItem[]>, destination: string) {
    void upload.upload(items, destination);
  }

  /** The row that takes the focus once `gone` have left the list: the next one that stays, else the one before. */
  function neighbourOf(gone: FileEntry[]): string | null {
    const leaves = (entry: FileEntry) => gone.some((item) => item.path === entry.path);
    const first = visible.findIndex(leaves);
    return (visible.slice(first).find((entry) => !leaves(entry)) ?? visible.slice(0, Math.max(first, 0)).reverse().find((entry) => !leaves(entry)))?.path ?? null;
  }

  async function takeAway(entries: FileEntry[], change: () => Promise<boolean>) {
    const next = neighbourOf(entries);
    if (!await change()) return;
    leaveSelection();
    requestFocus(next);
  }
  const move = (entries: FileEntry[], destination: string) => takeAway(entries, () => operations.move(entries, destination));

  function openFile(entry: FileEntry) {
    onFilePreview?.({ key: `projects/${projectId}/${entry.path}`, originalName: entry.name, size: entry.size ?? 0, lastModified: entry.lastModified ?? '' });
  }

  const entryActions: StorageEntryActions = {
    open: (entry) => { if (entry.type === 'directory') navigate(entry.path); else openFile(entry); },
    download: (entries) => void operations.download(entries),
    copyUrl: (entry) => void operations.copyUrl(entry),
    uploadInto: (folder) => pickers.pickFiles(folder.path),
    rename: (entry) => { if (!busy) setEditing({ kind: 'rename', path: entry.path }); },
    move: (entries) => setDialog({ kind: 'move', entries }),
    showInfo: (entry) => setDialog({ kind: 'info', entry }),
    remove: (entries) => void takeAway(entries, () => operations.remove(entries)),
  };
  const folderActions: StorageFolderActions = {
    createFolder: () => setEditing({ kind: 'create', type: 'directory' }),
    createFile: () => setEditing({ kind: 'create', type: 'file' }),
    uploadFiles: () => pickers.pickFiles(path),
    uploadFolder: () => pickers.pickFolder(path),
    selectAll: () => { if (mobile) setSelectMode(true); selection.selectAll(); },
    refresh: () => void reload(),
  };

  const folderName = path ? lastName(path) : t('list.root');
  const menus = useStorageMenus({
    projectId, selection, entryActions, folderActions, folderName, busy, mobile,
    onSelectMode: (entry) => { setSelectMode(true); selection.selectOnly(entry.path); },
    onClearSelection: leaveSelection,
  });

  async function commitCreate(type: 'file' | 'directory', name: string) {
    setEditing(null);
    if (type === 'directory') {
      if (await operations.createFolder(path, name)) requestFocus(`${path}${name}/`);
      return;
    }
    const created = await operations.createFile(path, name);
    if (created) openFile({ name, path: created, type: 'file', size: 0 });
  }

  async function commitRename(entry: FileEntry, name: string) {
    setEditing(null);
    const renamed = entry.type === 'directory' ? `${parentPath(entry.path)}${name}/` : entry.path;
    requestFocus(await operations.rename(entry, name) ? renamed : entry.path);
  }

  function renderEditor(entry: FileEntry) {
    if (editing?.kind !== 'rename' || editing.path !== entry.path) return null;
    return <InlineNameInput layout="list" depth={0} label={t('menu.rename')} initialValue={entry.name} kind={entry.type}
      siblingNames={list.entries.filter((item) => item.path !== entry.path).map((item) => item.name)}
      onCancel={() => { requestFocus(entry.path); setEditing(null); }}
      onCommit={(name) => void commitRename(entry, name)} />;
  }

  const names = list.entries.map((entry) => entry.name);
  const createField = editing?.kind === 'create' && <InlineNameInput key={editing.type} layout="list" depth={0} kind={editing.type} siblingNames={names}
    initialValue={editing.type === 'file' ? untakenName(t('list.untitled'), '.md', names) : ''}
    onCancel={() => { requestFocus(selection.active); setEditing(null); }} onCommit={(name) => void commitCreate(editing.type, name)} />;
  const showBar = selectMode || (!mobile && selection.chosen.length > 1);

  return (
    <div className="storage-panel" {...drag.panelProps}>
      <StoragePanelHeader><StorageUsageText usage={usage} /></StoragePanelHeader>
      <StorageToolbar actions={folderActions} sort={sort} onSortChange={setSort} busy={busy} mobile={mobile} />
      <FilterField label={t('list.filter')} value={filter} onChange={setFilter} />
      <PathBreadcrumb mobile={mobile} path={path} rootLabel={t('list.root')} navigationLabel={t('list.path')} onNavigate={navigate}
        crumbProps={(crumb) => ({ ...drag.folderProps(crumb), className: crumb !== path && drag.dropTarget?.path === crumb ? 'is-drop-target' : '' })} />
      <StorageUploadStatus progress={upload.progress} previews={upload.previews} failures={upload.failures} onCancel={upload.cancel} onRetry={(failures) => { if (busy) showToast(t('list.busy')); else void upload.retry(failures); }} onDismissFailures={upload.dismissFailures} />
      <StorageEntryList projectId={projectId} entries={visible} selection={selection} drag={drag} selectMode={selectMode} showDate={sort.key === 'date'} mobile={mobile}
        pending={list.loading || busy} activeTabId={activeTabId} focusRequest={focusRequest} renderEditor={renderEditor}
        actions={{ open: entryActions.open, rename: entryActions.rename, remove: entryActions.remove, goToParent: () => { if (path) navigate(parentPath(path), path); } }}
        onMenu={menus.openEntryMenu} onAreaMenu={menus.openFolderMenu}
        before={createField}
        after={<StorageListNotices loading={list.loading} error={list.error} isEmpty={!visible.length && !createField} filter={filter} hasMore={list.nextCursor !== null} loadingMore={list.loadingMore}
          sentinelRef={sentinelRef} canDrop={!mobile} onRetry={() => void (list.nextCursor !== null ? list.loadMore() : reload())} onLoadMore={() => void list.loadMore()} onClearFilter={() => setFilter('')} onUpload={folderActions.uploadFiles} onCreateFolder={folderActions.createFolder} />} />
      {showBar && <StorageSelectionBar entries={selection.chosen} actions={entryActions} busy={busy} onClear={leaveSelection} />}
      {drag.dropTarget?.kind === 'upload' && <div role="status" className="storage-drop-hint floating-surface">
        <Icon name="upload" size={24} />
        <span>{t('list.dropInto', { folder: drag.dropTarget.path ? lastName(drag.dropTarget.path) : t('list.root') })}</span>
        <small>{t('list.dropIntoHint')}</small>
      </div>}
      <div className="sr-only" role="status">{selection.chosen.length ? t('selection.count', { count: selection.chosen.length }) : announcement}</div>
      {pickers.inputs}
      {menus.element}
      {dialog?.kind === 'info' && <StorageInfoDialog entry={dialog.entry} backend={backend} rawPath={storageRawPath(projectId, dialog.entry.path)} mobile={mobile} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'move' && <StorageMovePicker backend={backend} entries={dialog.entries} initialPath={path} mobile={mobile} onCancel={() => setDialog(null)}
        onMove={(destination) => { setDialog(null); void move(dialog.entries, destination); }} />}
    </div>
  );
}
