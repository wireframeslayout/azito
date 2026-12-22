import type { ContextMenuItem } from '../ContextMenu';
import type { FileEntry } from '../files/backend/FilesBackend';
import { commandKeyLabel } from '../../lib/platformKeys';
import { Icon, type IconName } from '../ui/Icon';
import type { StorageSort, StorageSortKey } from './storageList';

/** What can be done to entries. The menus, the sheet and the keyboard all call these, so an operation is written once. */
export interface StorageEntryActions {
  open: (entry: FileEntry) => void;
  download: (entries: FileEntry[]) => void;
  copyUrl: (entry: FileEntry) => void;
  uploadInto: (folder: FileEntry) => void;
  rename: (entry: FileEntry) => void;
  move: (entries: FileEntry[]) => void;
  showInfo: (entry: FileEntry) => void;
  remove: (entries: FileEntry[]) => void;
}

/** What can be done to the folder being shown. */
export interface StorageFolderActions {
  createFolder: () => void;
  createFile: () => void;
  uploadFiles: () => void;
  uploadFolder: () => void;
  selectAll: () => void;
  refresh: () => void;
}

export type Translate = (key: string, options?: Record<string, unknown>) => string;

const SEPARATOR: ContextMenuItem = { label: '', separator: true, onClick: () => {} };

function item(icon: IconName, label: string, onClick: () => void, extra: Partial<ContextMenuItem> = {}): ContextMenuItem {
  return { icon: <Icon name={icon} size={16} />, label, onClick, ...extra };
}

/** `busy` (an operation is running) leaves only what changes nothing. */
export function entryMenuItems(entry: FileEntry, actions: StorageEntryActions, t: Translate, busy = false): ContextMenuItem[] {
  const specific = entry.type === 'directory'
    ? [item('upload', t('menu.uploadHere'), () => actions.uploadInto(entry), { disabled: busy })]
    : [
      item('download', t('menu.download'), () => actions.download([entry])),
      item('link', t('menu.copyUrl'), () => actions.copyUrl(entry)),
    ];
  return [
    item(entry.type === 'directory' ? 'folder-open' : 'file', t('menu.open'), () => actions.open(entry), { disabled: busy && entry.type === 'directory' }),
    ...specific,
    SEPARATOR,
    item('edit', t('menu.rename'), () => actions.rename(entry), { shortcut: 'F2', disabled: busy }),
    item('arrow-right', t('menu.move'), () => actions.move([entry]), { disabled: busy }),
    SEPARATOR,
    item('info', t('menu.info'), () => actions.showInfo(entry)),
    SEPARATOR,
    item('trash', t('menu.delete'), () => actions.remove([entry]), { shortcut: 'Del', danger: true, disabled: busy }),
  ];
}

export function selectionMenuItems(entries: FileEntry[], actions: StorageEntryActions, clear: () => void, t: Translate, busy = false): ContextMenuItem[] {
  return [
    item('arrow-right', t('menu.move'), () => actions.move(entries), { disabled: busy }),
    SEPARATOR,
    item('trash', t('menu.delete'), () => actions.remove(entries), { shortcut: 'Del', danger: true, disabled: busy }),
    SEPARATOR,
    item('close', t('menu.clearSelection'), clear, { shortcut: 'Esc' }),
  ];
}

export function uploadMenuItems(actions: StorageFolderActions, t: Translate): ContextMenuItem[] {
  return [
    item('file-plus', t('menu.uploadFiles'), actions.uploadFiles),
    item('folder-plus', t('menu.uploadFolder'), actions.uploadFolder),
  ];
}

export function folderMenuItems(actions: StorageFolderActions, t: Translate, busy = false): ContextMenuItem[] {
  return [
    item('folder-plus', t('menu.newFolder'), actions.createFolder, { disabled: busy }),
    item('file-plus', t('menu.newFile'), actions.createFile, { disabled: busy }),
    SEPARATOR,
    item('upload', t('menu.uploadFiles'), actions.uploadFiles, { disabled: busy }),
    item('upload', t('menu.uploadFolder'), actions.uploadFolder, { disabled: busy }),
    SEPARATOR,
    item('select-all', t('menu.selectAll'), actions.selectAll, { shortcut: commandKeyLabel('A') }),
    item('refresh', t('menu.refresh'), actions.refresh, { disabled: busy }),
  ];
}

export function sortMenuItems(sort: StorageSort, onChange: (sort: StorageSort) => void, t: Translate): ContextMenuItem[] {
  const keys: StorageSortKey[] = ['name', 'date', 'size'];
  return [
    ...keys.map((key) => ({ label: t(`sort.${key}`), selected: sort.key === key, onClick: () => onChange({ ...sort, key }) })),
    SEPARATOR,
    ...(['asc', 'desc'] as const).map((direction) => ({ label: t(`sort.${direction}`), selected: sort.direction === direction, onClick: () => onChange({ ...sort, direction }) })),
  ];
}
