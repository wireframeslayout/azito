import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { isFileDrag } from '../../../lib/fileDrag';

/** How long a drag rests on a closed folder before it opens. */
const OPEN_DELAY_MS = 700;

export interface TreeDropTarget { folder: string; count: number; x: number; y: number }

interface UseTreeDropOptions {
  rootPath: string;
  enabled: boolean;
  expandDir: (path: string) => Promise<void>;
  onDrop: (transfer: DataTransfer, folder: string) => void;
}

/**
 * Files from outside dragged onto the tree. A row says which folder it stands for (`data-drop-folder`: a folder itself, a
 * file's parent); anywhere else is the top folder. Tabs and storage entries being dragged are not files.
 */
export function useTreeDrop({ rootPath, enabled, expandDir, onDrop }: UseTreeDropOptions) {
  const [target, setTarget] = useState<TreeDropTarget | null>(null);
  const resting = useRef<{ folder: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  function stopResting() {
    if (resting.current) clearTimeout(resting.current.timer);
    resting.current = null;
  }
  function leave() {
    stopResting();
    setTarget(null);
  }
  useEffect(() => stopResting, []);

  function restOn(folder: string, closed: boolean) {
    if (resting.current?.folder === folder) return;
    stopResting();
    if (closed) resting.current = { folder, timer: setTimeout(() => void expandDir(folder), OPEN_DELAY_MS) };
  }

  const handlers = {
    onDragOver(event: DragEvent) {
      if (!enabled || !isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      const row = (event.target as Element).closest('[data-drop-folder]');
      const folder = row?.getAttribute('data-drop-folder') ?? rootPath;
      restOn(folder, row?.getAttribute('data-drop-closed') === 'true');
      const count = Array.from(event.dataTransfer.items).filter((item) => item.kind === 'file').length;
      setTarget({ folder, count, x: event.clientX, y: event.clientY });
    },
    onDragLeave(event: DragEvent) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leave();
    },
    onDrop(event: DragEvent) {
      if (!enabled || !isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const folder = target?.folder ?? rootPath;
      leave();
      onDrop(event.dataTransfer, folder);
    },
  };

  return { target, handlers };
}
