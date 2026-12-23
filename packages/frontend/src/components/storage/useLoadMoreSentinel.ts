import { useEffect, useState } from 'react';

/** Loads the next page when the returned ref's element is in view, as long as `enabled`. A new `loadMore` (the next page) looks again, so a list shorter than its box keeps filling. */
export function useLoadMoreSentinel(enabled: boolean, loadMore: () => Promise<void>): (node: HTMLElement | null) => void {
  const [node, setNode] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!node || !enabled || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((observed) => { if (observed.some((item) => item.isIntersecting)) void loadMore(); });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, enabled, loadMore]);
  return setNode;
}
