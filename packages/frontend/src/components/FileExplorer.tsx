import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { HostPathApi } from '@azito/shared';
import { useTranslation } from 'react-i18next';
import { ServerFilesBackend } from './files/backend/ServerFilesBackend';
import { useToast } from '../hooks/useToast';
import { useSeenAgain } from '../hooks/useSeenAgain';
import { Icon } from './ui/Icon';
import { FilterField, LoadingState } from './ui';
import { useContextMenu } from './ContextMenu';
import ContextMenu from './ContextMenu';
import type { ContextMenuItem } from './ContextMenu';
import { useLongPress, longPressStyle } from '../hooks/useLongPress';
import { useFileTree } from './files/useFileTree';
import type { TreeNode } from './files/useFileTree';
import { useFileCrud } from './files/useFileCrud';
import { downloadFile } from './files/useFileDownload';
import { useServerPath } from '../hooks/useServerPath';
import { parentOrRoot } from '../lib/serverPath';
import FileTree from './files/FileTree';
import { filterFileTree } from './files/filterFileTree';
import DeleteConfirmModal from './files/DeleteConfirmModal';
import type { FileAddActions } from './files/FileSidebarHeader';
import { collectStorageDrop } from './storage/storageDrop';
import { useUploadPickers } from './storage/StorageUploadInputs';
import { useFileUploadView } from './files/upload/FileUploadProvider';
import type { UploadOrigin } from './files/upload/uploadItems';
import { useTreeDrop } from './files/upload/useTreeDrop';
import { treeUploadState } from './files/upload/treeUploadState';
import { FileUploadStatus } from './files/upload/FileUploadStatus';
import { UploadConflictDialog } from './files/upload/UploadConflictDialog';

export { FilePreviewPanel } from './files/FilePreviewPanel';

export interface FileExplorerProps {
  serverName: string;
  rootPath: string;
  projectId?: number;
  onFileSelect?: (serverName: string, filePath: string) => void;
  onRefreshRef?: (fn: () => void) => void;
  /** Where the header's "add" menu reaches the tree: it lives outside it. */
  actionsRef?: MutableRefObject<FileAddActions | null>;
  /** The file marked as open, when the owner decides it: a press alone does not move the mark then. */
  selectedPath?: string | null;
  onRenamed?: (from: string, to: string, type: 'file' | 'directory') => void;
  onDeleted?: (path: string, type: 'file' | 'directory') => void;
  /** Why the folder itself could not be listed; null once it can. */
  onRootError?: (error: string | null) => void;
  /** What has been listed is read again each time this turns true again, with what is open staying open. */
  isSeen?: boolean;
  /** The rows of the tree are operated by the keyboard too. */
  focusableRows?: boolean;
}

/** Waits for the server's OS (every path it builds depends on it), then shows the tree. */
export default function FileExplorer(props: FileExplorerProps) {
  const pathApi = useServerPath(props.serverName);
  if (!pathApi) return <LoadingState />;
  return <FileExplorerTree {...props} pathApi={pathApi} />;
}

function FileExplorerTree({ serverName, rootPath, projectId, onFileSelect, onRefreshRef, actionsRef, selectedPath: givenPath, onRenamed, onDeleted, onRootError, focusableRows, isSeen = false, pathApi }: FileExplorerProps & { pathApi: HostPathApi }) {
  const { t } = useTranslation('files');
  const { showToast } = useToast();
  const [filter, setFilter] = useState('');
  const [ownPath, setSelectedPath] = useState<string | null>(null);
  const selectedPath = givenPath === undefined ? ownPath : givenPath;
  const backend = useMemo(() => new ServerFilesBackend(serverName, projectId), [serverName, projectId]);
  const { tree, loading, error, rootError, loadRoot, toggleDir, expandDir, refreshDir, syncDirs, syncRead, getSiblingNames } = useFileTree(backend, rootPath);
  useSeenAgain(isSeen, () => void syncRead());
  const { menu: contextMenu, show: showContextMenu, showAt: showContextMenuAt, hide: hideContextMenu } = useContextMenu();
  const bindLongPress = useLongPress();
  const bindAreaLongPress = useLongPress();

  const crud = useFileCrud({
    backend,
    rootPath,
    pathApi,
    loadRoot,
    expandDir,
    refreshDir,
    onRenamed,
    onDeleted,
    onFileCreated: (filePath) => {
      setSelectedPath(filePath);
      onFileSelect?.(serverName, filePath);
    },
  });

  const upload = useFileUploadView({ serverName, rootPath }, { syncDirs, expandDir });
  /** Everything about where an upload goes, fixed when it is started. */
  const originOf = useCallback((destination: string): UploadOrigin | null => (
    projectId === undefined ? null : { serverName, projectId, rootPath, destination, pathApi }
  ), [serverName, projectId, rootPath, pathApi]);
  const send = (collect: Parameters<typeof upload.upload>[0], destination: string) => {
    const origin = originOf(destination);
    if (origin) void upload.upload(collect, origin);
  };
  // The dialog's answer comes later: the origin is taken when the dialog is opened.
  const picking = useRef<UploadOrigin | null>(null);
  const inputs = useUploadPickers((items) => { if (picking.current) void upload.upload(async () => items, picking.current); });
  const pickers = useMemo(() => ({
    pickFiles: (destination: string, accept?: string) => { picking.current = originOf(destination); inputs.pickFiles(destination, accept); },
    pickFolder: (destination: string) => { picking.current = originOf(destination); inputs.pickFolder(destination); },
  }), [originOf, inputs]);
  const drop = useTreeDrop({
    rootPath,
    enabled: projectId !== undefined,
    expandDir,
    onDrop: (transfer, folder) => send(() => collectStorageDrop(transfer), folder),
  });

  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = {
      createFile: () => void crud.startCreate(rootPath, 'file'),
      createFolder: () => void crud.startCreate(rootPath, 'directory'),
      uploadFiles: () => pickers.pickFiles(rootPath),
      uploadFolder: () => pickers.pickFolder(rootPath),
      uploadMedia: () => pickers.pickFiles(rootPath, 'image/*,video/*'),
    };
    return () => { actionsRef.current = null; };
  });

  const handleClick = useCallback((node: TreeNode) => {
    if (node.type === 'directory') {
      toggleDir(node.path);
    } else {
      setSelectedPath(node.path);
      onFileSelect?.(serverName, node.path);
    }
  }, [toggleDir, serverName, onFileSelect]);

  const buildMenuItems = useCallback((node: TreeNode) => {
    const isDir = node.type === 'directory';
    const parentPath = isDir ? node.path : parentOrRoot(pathApi, node.path, rootPath);
    return [
      { label: t('explorer.newFile'), icon: <Icon name="file-plus" size={14} />, onClick: () => crud.startCreate(parentPath, 'file') },
      { label: t('explorer.newFolder'), icon: <Icon name="folder-plus" size={14} />, onClick: () => crud.startCreate(parentPath, 'directory') },
      ...(projectId === undefined ? [] : [{ label: t('upload.here'), icon: <Icon name="upload" size={14} />, onClick: () => pickers.pickFiles(parentPath) }]),
      { separator: true, label: '', onClick: () => {} },
      { label: t('explorer.rename'), icon: <Icon name="edit" size={14} />, onClick: () => crud.startRename(node.path, node.name, node.type) },
      { label: t('explorer.copyPath'), icon: <Icon name="clipboard" size={14} />, onClick: () => { navigator.clipboard.writeText(node.path); showToast(t('explorer.pathCopied')); } },
      {
        label: t('explorer.download'),
        icon: <Icon name="download" size={14} />,
        disabled: isDir,
        title: isDir ? t('explorer.downloadNotSupported') : undefined,
        onClick: () => {
          if (isDir) return;
          void downloadFile(backend, node.path, node.name).catch(() => showToast(t('explorer.downloadFailed')));
        },
      },
      { separator: true, label: '', onClick: () => {} },
      { label: t('explorer.delete'), icon: <Icon name="trash" size={14} />, danger: true, onClick: () => crud.startDelete(node.path, node.type) },
    ];
  }, [t, crud, rootPath, pathApi, backend, showToast, projectId, pickers]);

  const buildAreaMenuItems = useCallback((): ContextMenuItem[] => [
    { label: t('explorer.newFile'), icon: <Icon name="file-plus" size={14} />, onClick: () => crud.startCreate(rootPath, 'file') },
    { label: t('explorer.newFolder'), icon: <Icon name="folder-plus" size={14} />, onClick: () => crud.startCreate(rootPath, 'directory') },
    ...(projectId === undefined ? [] : [{ label: t('upload.here'), icon: <Icon name="upload" size={14} />, onClick: () => pickers.pickFiles(rootPath) }]),
    { separator: true, label: '', onClick: () => {} },
    { label: t('explorer.refresh'), icon: <Icon name="refresh" size={14} />, onClick: () => loadRoot() },
  ], [t, crud, rootPath, loadRoot, projectId, pickers]);

  const handleContextMenu = useCallback((node: TreeNode, e: React.MouseEvent) => {
    showContextMenu(e, buildMenuItems(node));
  }, [showContextMenu, buildMenuItems]);

  const handleLongPress = useCallback((node: TreeNode, x: number, y: number) => {
    showContextMenuAt(x, y, buildMenuItems(node));
  }, [showContextMenuAt, buildMenuItems]);

  useEffect(() => {
    onRefreshRef?.(loadRoot);
  }, [onRefreshRef, loadRoot]);

  useEffect(() => {
    onRootError?.(rootError);
    // The callback may be made anew at every render; the reason is what changes.
  }, [rootError]);

  const visibleTree = filter ? filterFileTree(tree, filter, crud.pendingRename?.path, crud.pendingCreate?.parentPath) : tree;
  const areaLongPressHandlers = bindAreaLongPress((x, y) => showContextMenuAt(x, y, buildAreaMenuItems()));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <FilterField label={t('explorer.filterLoaded')} value={filter} onChange={setFilter} />
      <div
        className={`file-tree-area${drop.target?.folder === rootPath ? ' is-drop-target' : ''}`}
        {...drop.handlers}
        style={{ flex: 1, overflowY: 'auto', padding: '4px 0', ...longPressStyle }}
        onContextMenu={(e) => showContextMenu(e, buildAreaMenuItems())}
        onTouchStart={(e) => {
          if ((e.target as HTMLElement).closest('.row-hover')) return;
          areaLongPressHandlers.onTouchStart(e);
        }}
        onTouchEnd={areaLongPressHandlers.onTouchEnd}
        onTouchMove={areaLongPressHandlers.onTouchMove}
      >
        {loading && <LoadingState />}
        {error && <div style={{ padding: 12, fontSize: 'var(--font-sm)', color: 'var(--danger)' }}>{error}</div>}
        {!loading && !error && tree.length === 0 && (
          <div style={{ padding: 12, fontSize: 'var(--font-sm)', color: 'var(--text-dim)' }}>{t('explorer.emptyDirectory')}</div>
        )}
        <div role="status" style={{ fontSize: 'var(--font-sm)', color: 'var(--text)' }}>{!loading && !error && filter && tree.length > 0 && !visibleTree.length ? <div style={{ padding: 'var(--space-3)' }}>{t('explorer.noFiltered')}</div> : null}</div>
        <FileTree
          nodes={visibleTree}
          selectedPath={selectedPath}
          rootPath={rootPath}
          pathApi={pathApi}
          pendingCreate={crud.pendingCreate}
          pendingRename={crud.pendingRename}
          onSelect={handleClick}
          onContextMenu={handleContextMenu}
          onLongPress={handleLongPress}
          onCommitCreate={crud.commitCreate}
          onCancelCreate={crud.cancelCreate}
          onCommitRename={crud.commitRename}
          onCancelRename={crud.cancelRename}
          getSiblingNames={getSiblingNames}
          longPressHandlers={bindLongPress}
          focusableRows={focusableRows}
          upload={treeUploadState(drop.target, upload.sent, upload.pending)}
        />
      </div>

      <FileUploadStatus viewing={{ serverName, rootPath }} batch={upload.batch} failures={upload.failures} onCancel={upload.cancel} onRetry={(again) => void upload.retry(again)} onDismiss={upload.dismissFailures} />
      {drop.target && drop.target.count > 0 && (
        <div className="tree-drop-hint" style={{ left: drop.target.x + 12, top: drop.target.y + 12 }}>
          <Icon name="upload" size={14} style={{ color: 'var(--accent)' }} />
          {t('upload.dropHint', { count: drop.target.count, name: pathApi.basename(drop.target.folder) })}
        </div>
      )}
      {upload.question && <UploadConflictDialog question={upload.question} viewing={{ serverName, rootPath }} />}
      {inputs.inputs}

      {contextMenu && <ContextMenu menu={contextMenu} onClose={hideContextMenu} />}
      <DeleteConfirmModal
        target={crud.deleteTarget}
        contextLabel={serverName}
        onConfirm={crud.confirmDelete}
        onClose={crud.cancelDelete}
        loading={crud.deleteLoading}
      />
    </div>
  );
}
