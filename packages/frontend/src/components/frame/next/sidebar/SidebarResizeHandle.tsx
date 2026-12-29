import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

const KEY_STEP = 16;

interface SidebarResizeHandleProps {
  label: string;
  /** The saved width. */
  width: number;
  /** The drawn width and its widest, as last measured: what is told of the handle. */
  drawn: { width: number; limit: number };
  minWidth: number;
  defaultWidth: number;
  /** The width as drawn now and the widest it can be drawn: a narrow window draws less than the saved width. */
  measure: () => { width: number; limit: number };
  onResize: (width: number) => void;
  onCommit: (width: number) => void;
}

interface Drag {
  startX: number;
  startWidth: number;
  limit: number;
  /** The saved width, which a narrow window may draw narrower than. */
  savedWidth: number;
  /** Null while the drawn width has not been changed. */
  width: number | null;
}

/** The handle on the right edge of a column: dragged, moved with the left and right arrows, double-clicked to reset. */
export default function SidebarResizeHandle({ label, width, drawn, minWidth, defaultWidth, measure, onResize, onCommit }: SidebarResizeHandleProps) {
  const drag = useRef<Drag | null>(null);
  const clamp = (value: number, limit: number): number => Math.round(Math.max(minWidth, Math.min(limit, value)));

  const end = () => {
    const ended = drag.current;
    drag.current = null;
    if (ended && ended.width !== null) onCommit(ended.width);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // No text is selected while dragging.
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = measure();
    drag.current = { startX: event.clientX, startWidth: start.width, limit: start.limit, savedWidth: width, width: null };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    // The button was released where no event told of it.
    if (event.buttons === 0) return end();
    const next = clamp(current.startWidth + event.clientX - current.startX, current.limit);
    // A drag that shows no change keeps the saved width.
    current.width = next === current.startWidth ? null : next;
    onResize(current.width ?? current.savedWidth);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const start = measure();
    const next = clamp(start.width + (event.key === 'ArrowLeft' ? -KEY_STEP : KEY_STEP), start.limit);
    if (next !== start.width) onCommit(next);
  };

  return (
    <div
      className="next-sidebar-resize"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={minWidth}
      aria-valuemax={drawn.limit}
      aria-valuenow={drawn.width}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onCommit(defaultWidth)}
      onKeyDown={onKeyDown}
    />
  );
}
