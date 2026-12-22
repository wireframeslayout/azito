import { useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ContextMenu, { useContextMenu, type ContextMenuItem } from '../ContextMenu';
import type { FileEntry } from '../files/backend/FilesBackend';
import { ActionSheet } from '../ui';
import { Icon } from '../ui/Icon';
import { entryDetails, entrySummary, selectionSummary } from './entryText';
import { EntryIcon } from './StorageEntryRow';
import { storageRawPath } from './storageFiles';
import { targetsOf } from './storageListKeys';
import { entryMenuItems, folderMenuItems, selectionMenuItems, type StorageEntryActions, type StorageFolderActions } from './storageMenuItems';
import type { StorageSelection } from './useStorageSelection';

interface UseStorageMenusOptions {
  projectId: number;
  selection: StorageSelection;
  entryActions: StorageEntryActions;
  folderActions: StorageFolderActions;
  folderName: string;
  busy: boolean;
  mobile: boolean;
  /** The pointer cannot hover (a tablet), so the rows offer no checkbox: the menu offers the select mode as on a phone. */
  touch: boolean;
  /** Starts the select mode with this entry. */
  onSelectMode: (entry: FileEntry) => void;
  onClearSelection: () => void;
}

interface Sheet { title: string; icon?: ReactNode; description?: string; items: ContextMenuItem[] }

/** The menus of the list: at the pointer on a wide screen, in a sheet on a phone, with the same items. */
export function useStorageMenus({ projectId, selection, entryActions, folderActions, folderName, busy, mobile, touch, onSelectMode, onClearSelection }: UseStorageMenusOptions) {
  const { t, i18n } = useTranslation('storage');
  const { menu, showAt, hide } = useContextMenu();
  // The sheet keeps its content while it slides away.
  const [sheet, setSheet] = useState<Sheet>({ title: '', items: [] });
  const [sheetOpen, setSheetOpen] = useState(false);

  function openSheet(next: Sheet) { setSheet(next); setSheetOpen(true); }

  function withSelect(entry: FileEntry): ContextMenuItem[] {
    const select: ContextMenuItem = { label: t('menu.select'), icon: <Icon name="check" size={16} />, onClick: () => onSelectMode(entry) };
    return [select, ...entryMenuItems(entry, entryActions, t, busy)];
  }

  function openEntrySheet(entry: FileEntry) {
    openSheet({ title: entry.name, icon: <EntryIcon entry={entry} rawPath={storageRawPath(projectId, entry.path)} />, description: entryDetails(entry, i18n.language), items: withSelect(entry) });
  }

  function openEntryMenu(entry: FileEntry, x: number, y: number, anchor?: HTMLElement) {
    if (mobile) { openEntrySheet(entry); return; }
    if (menu && anchor && menu.anchor === anchor) { hide(); return; }
    if (!selection.isSelected(entry.path)) selection.selectOnly(entry.path);
    const targets = targetsOf(entry, selection);
    if (targets.length > 1) {
      showAt(x, y, selectionMenuItems(targets, entryActions, onClearSelection, t, busy), { label: t('selection.count', { count: targets.length }), footer: selectionSummary(targets, t), anchor });
    } else {
      showAt(x, y, touch ? withSelect(entry) : entryMenuItems(entry, entryActions, t, busy), { label: entry.name, footer: entrySummary(entry), anchor });
    }
  }

  function openFolderMenu(x: number, y: number) {
    const items = folderMenuItems(folderActions, t, busy);
    if (mobile) openSheet({ title: folderName, items });
    else showAt(x, y, items, { label: folderName });
  }

  const element: ReactNode = <>
    {menu && <ContextMenu menu={menu} onClose={hide} />}
    {mobile && <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} {...sheet} />}
  </>;
  return { openEntryMenu, openFolderMenu, element };
}
