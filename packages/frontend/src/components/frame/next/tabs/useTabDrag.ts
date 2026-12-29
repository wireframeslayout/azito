import { useCallback, useEffect, useState } from 'react';
import type { PaneDrag } from '../../../workspace/SplitLayout';

/**
 * The tab being dragged. A drag whose `dragend` never comes (its tab left the page) is let go by the next press or
 * Escape, so the content does not stay deaf to the pointer.
 */
export function useTabDrag() {
  const [drag, setDrag] = useState<PaneDrag | null>(null);
  const end = useCallback(() => setDrag(null), []);
  useEffect(() => {
    if (!drag) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') end(); };
    window.addEventListener('pointerdown', end, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', end, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [drag, end]);
  return { drag, start: setDrag, end };
}
