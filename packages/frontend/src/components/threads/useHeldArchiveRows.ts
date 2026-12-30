import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useHeldStill } from '../../hooks/useHeldStill';
import { useKeptPlaces } from '../../hooks/useKeptPlaces';
import { usePressGuard } from '../../hooks/usePressGuard';
import { useRestingHold } from '../../hooks/useRestingHold';
import type { ThreadSummary } from '../../hooks/useThreads';

export interface ArchiveRow {
  key: string;
  /** It left the list and only keeps its place: it cannot be pressed. */
  gone: boolean;
  thread: ThreadSummary;
}

/**
 * The rows of the archive as drawn: nothing moves under a mouse, a finger or the keys. A row that left stays until the
 * mouse leaves or nothing was done for a while; then the focus that was on it goes to the row in its place.
 */
export function useHeldArchiveRows(threads: ThreadSummary[], onRefused: (pressedKey: string) => void) {
  const { still, pressed, handlers: stillHandlers } = useHeldStill();
  /** A finger or a key was at the list and has not rested since. */
  const [touched, setTouched] = useState(false);
  /** Numbers the times a list left alone was laid out anew. */
  const [rests, setRests] = useState(0);
  const held = still || touched;
  const onRest = useCallback(() => {
    setTouched(false);
    setRests((n) => n + 1);
  }, []);
  const stir = useRestingHold(held, threads, pressed, onRest);
  const next = useMemo(() => [{ id: 'all', rows: threads.map((thread): ArchiveRow => ({ key: String(thread.id), gone: false, thread })) }], [threads]);
  const rows = useKeptPlaces(next, held, String(rests))[0].rows;

  const guard = usePressGuard((_clicked, pressedKey) => {
    if (pressedKey !== undefined) onRefused(pressedKey);
  });
  const touch = () => {
    setTouched(true);
    stir();
  };

  const list = useRef<HTMLDivElement>(null);
  // Read while drawing, when the rows of before are still there.
  const focused = list.current?.contains(document.activeElement) ? document.activeElement!.closest('li') : null;
  const before = focused && { item: focused, index: [...list.current!.querySelectorAll('li')].indexOf(focused) };
  useLayoutEffect(() => {
    if (!before || before.item.isConnected || document.activeElement !== document.body) return;
    const items = list.current!.querySelectorAll('li');
    (items[Math.min(before.index, items.length - 1)]?.querySelector('button') ?? list.current!).focus();
  });

  return {
    rows,
    listProps: {
      ref: list,
      tabIndex: -1,
      ...guard.handlers,
      onPointerDownCapture: (event: PointerEvent) => {
        guard.handlers.onPointerDownCapture(event);
        stillHandlers.onPointerDownCapture();
        touch();
      },
      onKeyDownCapture: (event: KeyboardEvent) => {
        guard.handlers.onKeyDownCapture(event);
        touch();
      },
      onPointerEnter: stillHandlers.onPointerEnter,
      onPointerMove: (event: PointerEvent) => {
        stillHandlers.onPointerMove(event);
        if (event.pointerType === 'mouse') stir();
      },
      onPointerLeave: (event: PointerEvent) => {
        stillHandlers.onPointerLeave();
        // A finger "leaves" each time it is lifted.
        if (event.pointerType === 'mouse') setTouched(false);
      },
      onWheel: stillHandlers.onWheel,
    },
  };
}
