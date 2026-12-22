import type { KeyboardEvent } from 'react';
import type { FileEntry } from '../files/backend/FilesBackend';
import type { StorageSelection } from './useStorageSelection';

export interface StorageListKeyActions {
  open: (entry: FileEntry) => void;
  rename: (entry: FileEntry) => void;
  remove: (entries: FileEntry[]) => void;
  goToParent: () => void;
  openMenu: (entry: FileEntry) => void;
  focusRow: (path: string) => void;
  /** Clears the selection and leaves the select mode. */
  clearSelection: () => void;
}

interface KeyContext {
  entries: FileEntry[];
  selection: StorageSelection;
  /** The select mode is on, also with nothing selected. */
  selectMode: boolean;
  actions: StorageListKeyActions;
}

/** An operation on a selected row is about the whole selection; on any other row, about that row. */
export function targetsOf(entry: FileEntry, selection: StorageSelection): FileEntry[] {
  return selection.isSelected(entry.path) ? selection.chosen : [entry];
}

function destinationIndex(key: string, current: number, last: number): number | null {
  switch (key) {
    case 'ArrowDown': return Math.min(current + 1, last);
    case 'ArrowUp': return Math.max(current - 1, 0);
    case 'Home': return 0;
    case 'End': return last;
    default: return null;
  }
}

function moveTo(event: KeyboardEvent, { entries, selection, actions }: KeyContext): boolean {
  const index = destinationIndex(event.key, entries.findIndex((entry) => entry.path === selection.active), entries.length - 1);
  if (index === null || !entries[index]) return false;
  const { path } = entries[index];
  if (event.shiftKey) selection.extendTo(path);
  else selection.setActive(path);
  actions.focusRow(path);
  return true;
}

/** The row the key was pressed in: itself, or a control inside it. */
function rowUnder(event: KeyboardEvent, entries: FileEntry[]): FileEntry | undefined {
  const path = (event.target as HTMLElement).closest<HTMLElement>('[role="row"][data-path]')?.dataset.path;
  return entries.find((entry) => entry.path === path);
}

/** Delete and F2 beside the rows are about the selection, which is visible; never about a row nothing points at. */
function actOnTargets(event: KeyboardEvent, targets: FileEntry[], actions: StorageListKeyActions): boolean {
  if (targets.length === 0) return false;
  if (event.key === 'F2') { if (targets.length === 1) actions.rename(targets[0]); return true; }
  if (event.key === 'Delete') { actions.remove(targets); return true; }
  return false;
}

/** Keys about the row that has the focus. Enter and Space belong to a control inside the row when that has the focus. */
function actOnRow(event: KeyboardEvent, entry: FileEntry, { selection, actions }: KeyContext): boolean {
  const onRow = (event.target as HTMLElement).getAttribute('role') === 'row';
  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { actions.openMenu(entry); return true; }
  if (event.key === 'Enter' && onRow) { actions.open(entry); return true; }
  if (event.key === ' ' && onRow) { selection.toggle(entry.path); return true; }
  return false;
}

function handle(event: KeyboardEvent, context: KeyContext): boolean {
  const { entries, selection, selectMode, actions } = context;
  if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp')) { actions.goToParent(); return true; }
  if (event.altKey) return false;
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() !== 'a') return false;
    selection.selectAll();
    return true;
  }
  if (event.key === 'Escape') { if (!selection.hasAny && !selectMode) return false; actions.clearSelection(); return true; }
  const entry = rowUnder(event, entries);
  return moveTo(event, context)
    || actOnTargets(event, entry ? targetsOf(entry, selection) : selection.chosen, actions)
    || (entry !== undefined && actOnRow(event, entry, context));
}

/** The keyboard of the storage list. Keys typed into a name field or an open menu are theirs. */
export function handleStorageListKey(event: KeyboardEvent, context: KeyContext): void {
  if ((event.target as HTMLElement).closest('input:not([type="checkbox"]), [role="menu"], [role="alert"]')) return;
  if (handle(event, context)) event.preventDefault();
}
