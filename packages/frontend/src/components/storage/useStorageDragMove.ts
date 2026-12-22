import { useState } from 'react';
import type { DragEvent } from 'react';
import type { FileEntry } from '../files/backend/FilesBackend';
import { isFileDrag, isStorageDrag, STORAGE_DRAG_TYPE } from '../../lib/fileDrag';
import { lastInputModality } from '../../lib/inputModality';
import { moveBlock } from './storageList';

interface UseStorageDragMoveOptions {
  /** False on a phone, where a drag scrolls. */
  enabled: boolean;
  /** The folder being shown: where files dropped beside the rows go. */
  currentPath: string;
  onMove: (entries: FileEntry[], destination: string) => void;
  onDropFiles: (transfer: DataTransfer, destination: string) => void;
  /** Names a drag of several entries, e.g. "3 items". */
  countLabel: (count: number) => string;
}

/** What follows the pointer: the entry's icon and name, or how many entries there are. The browser copies the element at once, so it can go right after. */
function showDragGhost(event: DragEvent, taken: FileEntry[], countLabel: (count: number) => string): void {
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost floating-surface';
  const icon = event.currentTarget.querySelector('.storage-row-icon')?.cloneNode(true);
  if (icon) ghost.append(icon);
  const name = document.createElement('span');
  name.textContent = taken.length === 1 ? taken[0].name : countLabel(taken.length);
  ghost.append(name);
  document.body.append(ghost);
  event.dataTransfer.setDragImage(ghost, -12, -12);
  setTimeout(() => ghost.remove());
}

export interface DropTarget { kind: 'move' | 'upload'; path: string }

/**
 * Drags over the storage list: its own rows onto a folder (move), and files of the operating system onto a folder or
 * the list (upload). The two carry different types, and any other drag (a tab) passes through untouched.
 */
export function useStorageDragMove({ enabled, currentPath, onMove, onDropFiles, countLabel }: UseStorageDragMoveOptions) {
  const [dragged, setDragged] = useState<FileEntry[]>([]);
  const [target, setTarget] = useState<DropTarget | null>(null);

  function accepts(event: DragEvent, destination: string): DropTarget | null {
    if (!enabled) return null;
    if (isFileDrag(event.dataTransfer)) return { kind: 'upload', path: destination };
    if (!isStorageDrag(event.dataTransfer) || dragged.length === 0 || moveBlock(dragged, destination)) return null;
    return { kind: 'move', path: destination };
  }

  function show(next: DropTarget | null) {
    setTarget((previous) => previous?.kind === next?.kind && previous?.path === next?.path ? previous : next);
  }

  function over(event: DragEvent, destination: string) {
    const next = accepts(event, destination);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = next.kind === 'move' ? 'move' : 'copy';
    show(next);
  }

  function drop(event: DragEvent, destination: string) {
    const next = accepts(event, destination);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    setTarget(null);
    setDragged([]);
    if (next.kind === 'move') onMove(dragged, destination);
    else onDropFiles(event.dataTransfer, destination);
  }

  return {
    dropTarget: target,
    isDragged: (path: string) => dragged.some((entry) => entry.path === path),
    /** For a row: `entries` is what the drag takes along (the whole selection, or this row). */
    sourceProps: (entries: () => FileEntry[]) => ({
      draggable: enabled,
      onDragStart: (event: DragEvent) => {
        event.stopPropagation();
        // A finger that stays down opens the menu; the same press must not pick the row up as well.
        if (lastInputModality() === 'touch') { event.preventDefault(); return; }
        const taken = entries();
        event.dataTransfer.effectAllowed = 'move';
        showDragGhost(event, taken, countLabel);
        event.dataTransfer.setData(STORAGE_DRAG_TYPE, JSON.stringify(taken.map((entry) => entry.path)));
        setDragged(taken);
      },
      onDragEnd: () => { setDragged([]); setTarget(null); },
    }),
    /** For a folder: a row or a step of the breadcrumb. */
    folderProps: (path: string) => ({
      onDragEnter: (event: DragEvent) => over(event, path),
      onDragOver: (event: DragEvent) => over(event, path),
      onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) show(null); },
      onDrop: (event: DragEvent) => drop(event, path),
    }),
    /** For the whole panel: files go to the folder being shown; its own rows are already there. */
    panelProps: {
      onDragEnter: (event: DragEvent) => over(event, currentPath),
      onDragOver: (event: DragEvent) => over(event, currentPath),
      onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) show(null); },
      onDrop: (event: DragEvent) => drop(event, currentPath),
    },
  };
}
