import { useEffect, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLongPress } from '../../hooks/useLongPress';
import type { FileEntry } from '../files/backend/FilesBackend';
import { StorageEntryRow } from './StorageEntryRow';
import { storageRawPath } from './storageFiles';
import { handleStorageListKey, targetsOf, type StorageListKeyActions } from './storageListKeys';
import type { useStorageDragMove } from './useStorageDragMove';
import type { StorageSelection } from './useStorageSelection';

/** The row to focus once the list has it: a path, or `null` for the first row. A new object is a new request. */
export type FocusRequest = { path: string | null } | null;

interface StorageEntryListProps {
  projectId: number;
  entries: FileEntry[];
  selection: StorageSelection;
  drag: ReturnType<typeof useStorageDragMove>;
  /** The select mode of a phone or tablet: a tap selects. */
  selectMode: boolean;
  showDate: boolean;
  mobile: boolean;
  /** The list or an operation is still working; a focus request waits for it. */
  pending: boolean;
  activeTabId?: string | null;
  focusRequest: FocusRequest;
  /** A field in place of a row (renaming), or `null`. */
  renderEditor: (entry: FileEntry) => ReactNode;
  actions: Omit<StorageListKeyActions, 'focusRow' | 'openMenu'>;
  onMenu: (entry: FileEntry, x: number, y: number, anchor?: HTMLElement) => void;
  onAreaMenu: (x: number, y: number) => void;
  /** Above the rows: the field for a new entry, an error. */
  before?: ReactNode;
  /** Below the rows: an empty state, "load more". */
  after?: ReactNode;
}

/**
 * The rows. A `grid` and not a `listbox`: every row holds controls of its own (a checkbox and a menu button), which a
 * listbox option may not. The rows are one tab stop; the arrow keys move between them.
 */
export function StorageEntryList({ projectId, entries, selection, drag, selectMode, showDate, mobile, pending, activeTabId, focusRequest, renderEditor, actions, onMenu, onAreaMenu, before, after }: StorageEntryListProps) {
  const { t } = useTranslation('storage');
  const region = useRef<HTMLDivElement>(null);
  const answered = useRef<FocusRequest>(null);
  const bindLongPress = useLongPress();

  const isUploadTarget = drag.dropTarget?.kind === 'upload' && !entries.some((entry) => entry.path === drag.dropTarget?.path);

  function rowOf(path: string | null): HTMLElement | null {
    const rows = Array.from(region.current?.querySelectorAll<HTMLElement>('[role="row"][data-path]') ?? []);
    return rows.find((row) => row.dataset.path === path) ?? null;
  }

  useEffect(() => {
    if (!focusRequest || pending || answered.current === focusRequest) return;
    answered.current = focusRequest;
    // The rows were replaced, so the focus fell back to the page. A control the user has gone to since keeps it.
    const current = document.activeElement;
    if (current && current !== document.body && !region.current?.contains(current)) return;
    (rowOf(focusRequest.path) ?? rowOf(entries[0]?.path ?? null) ?? region.current)?.focus();
  });

  function press(entry: FileEntry, event: MouseEvent) {
    if (selectMode || event.ctrlKey || event.metaKey) selection.toggle(entry.path);
    else if (event.shiftKey) selection.extendTo(entry.path);
    else { selection.clear(); selection.setActive(entry.path); actions.open(entry); }
  }

  function toggle(entry: FileEntry, withShift: boolean) {
    if (withShift) selection.extendTo(entry.path); else selection.toggle(entry.path);
    rowOf(entry.path)?.focus();
  }

  function openMenuByKey(entry: FileEntry) {
    const rect = rowOf(entry.path)?.getBoundingClientRect();
    if (rect) onMenu(entry, rect.left + rect.height, rect.bottom);
  }

  function renderRow(entry: FileEntry) {
    const editor = renderEditor(entry);
    if (editor) return <div key={entry.path} role="row"><div role="gridcell">{editor}</div></div>;
    return <StorageEntryRow key={entry.path} entry={entry} rawPath={storageRawPath(projectId, entry.path)} mobile={mobile} showDate={showDate}
      isSelected={selection.isSelected(entry.path)} isOpen={activeTabId === `storage-file:${projectId}:${entry.path}`}
      isTabStop={selection.active === entry.path} isSelecting={selectMode}
      isDropTarget={drag.dropTarget?.path === entry.path} isDragged={drag.isDragged(entry.path)}
      onPress={(event) => press(entry, event)} onToggle={(withShift) => toggle(entry, withShift)}
      onMenu={(x, y, anchor) => onMenu(entry, x, y, anchor)} onFocus={() => selection.setActive(entry.path)}
      gestures={{
        ...drag.sourceProps(() => targetsOf(entry, selection)),
        ...(entry.type === 'directory' ? drag.folderProps(entry.path) : {}),
        ...(selectMode ? {} : bindLongPress((x, y) => onMenu(entry, x, y))),
      }} />;
  }

  return (
    <div ref={region} className={`storage-list${isUploadTarget ? ' is-drop-target' : ''}`} tabIndex={-1}
      onKeyDown={(event) => handleStorageListKey(event, { entries, selection, selectMode, actions: { ...actions, openMenu: openMenuByKey, focusRow: (path) => rowOf(path)?.focus() } })}
      onClick={(event) => { if (event.target === event.currentTarget && !selectMode) selection.clear(); }}
      onContextMenu={(event) => { if ((event.target as HTMLElement).closest('input')) return; event.preventDefault(); onAreaMenu(event.clientX, event.clientY); }}>
      {before}
      {entries.length > 0 && <div role="grid" aria-label={t('list.contents')} aria-multiselectable="true" aria-busy={pending}>{entries.map(renderRow)}</div>}
      {after}
    </div>
  );
}
