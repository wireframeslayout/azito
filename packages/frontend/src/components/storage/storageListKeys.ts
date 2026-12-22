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
}

interface KeyContext {
  entries: FileEntry[];
  selection: StorageSelection;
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

/** Keys about the focused row. Enter and Space belong to a control inside the row when that has the focus. */
function actOnRow(event: KeyboardEvent, entry: FileEntry, { selection, actions }: KeyContext): boolean {
  const onRow = (event.target as HTMLElement).getAttribute('role') === 'row';
  const targets = targetsOf(entry, selection);
  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { actions.openMenu(entry); return true; }
  if (event.key === 'F2') { if (targets.length === 1) actions.rename(targets[0]); return true; }
  if (event.key === 'Delete') { actions.remove(targets); return true; }
  if (event.key === 'Enter' && onRow) { actions.open(entry); return true; }
  if (event.key === ' ' && onRow) { selection.toggle(entry.path); return true; }
  return false;
}

function handle(event: KeyboardEvent, context: KeyContext): boolean {
  const { entries, selection, actions } = context;
  if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp')) { actions.goToParent(); return true; }
  if (event.altKey) return false;
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() !== 'a') return false;
    selection.selectAll();
    return true;
  }
  if (event.key === 'Escape') { if (!selection.chosen.length) return false; selection.clear(); return true; }
  const entry = entries.find((item) => item.path === selection.active);
  return moveTo(event, context) || (entry !== undefined && actOnRow(event, entry, context));
}

/** The keyboard of the storage list. Keys typed into a name field or an open menu are theirs. */
export function handleStorageListKey(event: KeyboardEvent, context: KeyContext): void {
  if ((event.target as HTMLElement).closest('input:not([type="checkbox"]), [role="menu"], [role="alert"]')) return;
  if (handle(event, context)) event.preventDefault();
}
