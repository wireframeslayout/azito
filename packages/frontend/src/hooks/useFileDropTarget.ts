import { useRef, useState, type DragEvent } from 'react';
import { isFileDrag } from '../lib/windowAttachment';

interface FileDropTargetOptions {
  enabled: boolean;
  onFiles: (files: File[]) => void;
}

export interface FileDropTarget {
  isDragging: boolean;
  handlers: {
    onDragEnter: (e: DragEvent) => void;
    onDragOver: (e: DragEvent) => void;
    onDragLeave: (e: DragEvent) => void;
    onDrop: (e: DragEvent) => void;
  };
}

/**
 * A drop target for files. While `enabled`, a drag of files is taken (and not propagated, so a drop zone around it does not act
 * a second time); a drag of anything else (a tab) passes through untouched. Disabled, it does nothing at all.
 */
export function useFileDropTarget({ enabled, onFiles }: FileDropTargetOptions): FileDropTarget {
  const [isDragging, setIsDragging] = useState(false);
  const depth = useRef(0);

  const takes = (e: DragEvent): boolean => enabled && isFileDrag(e.dataTransfer);

  return {
    isDragging: enabled && isDragging,
    handlers: {
      onDragEnter: (e) => {
        if (!takes(e)) return;
        e.preventDefault();
        e.stopPropagation();
        depth.current += 1;
        setIsDragging(true);
      },
      onDragOver: (e) => {
        if (!takes(e)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      onDragLeave: (e) => {
        if (!takes(e)) return;
        e.stopPropagation();
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setIsDragging(false);
      },
      onDrop: (e) => {
        if (!takes(e)) return;
        e.preventDefault();
        e.stopPropagation();
        depth.current = 0;
        setIsDragging(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) onFiles(files);
      },
    },
  };
}
