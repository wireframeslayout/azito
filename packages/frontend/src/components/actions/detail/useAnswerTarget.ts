import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { MissingKey } from './kindTypes';

/** Tracks the marker placed by the answer control that owns the current missing part. */
export function useAnswerTarget(root: RefObject<HTMLElement | null>, send: RefObject<HTMLElement | null>, missing: MissingKey | null, enabled: boolean, revision: unknown, detail: unknown) {
  const [offscreen, setOffscreen] = useState(false);
  const find = useCallback((): HTMLElement | null => {
    if (!enabled || !missing) return null;
    return root.current?.querySelector<HTMLElement>('[data-answer-missing]') ?? null;
  }, [enabled, missing, root]);

  useEffect(() => {
    const panel = root.current;
    const target = find();
    if (!enabled || !panel || !target) {
      setOffscreen(false);
      return;
    }
    if (typeof IntersectionObserver === 'undefined') {
      setOffscreen(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting || entry.intersectionRatio < 0.5), {
      root: panel,
      rootMargin: `0px 0px -${send.current?.offsetHeight ?? 0}px 0px`,
      threshold: 0.5,
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [detail, enabled, find, missing, revision, root, send]);

  const goToAnswer = useCallback(() => {
    const target = find();
    const panel = root.current;
    if (!target || !panel) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const panelRect = panel.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const top = panel.scrollTop + targetRect.top - panelRect.top;
    const maxTop = Math.max(0, panel.scrollHeight - panel.clientHeight);
    panel.scrollTo?.({
      top: Math.min(top, maxTop),
      behavior: reduced || top > maxTop ? 'auto' : 'smooth',
    });
    target.focus({ preventScroll: true });
  }, [find, root]);

  return { offscreen, goToAnswer };
}
