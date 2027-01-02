/**
 * Puts each box back where it was, and again when its size changes: on a narrow screen the bottom menu comes back a moment
 * after the list does, and until then the list is taller and cannot be scrolled as far. Let go of once the person moves.
 * Returns what ends it.
 */
export function restoreScroll(places: readonly (readonly [Element, number])[]): () => void {
  const restore = () => places.forEach(([element, top]) => { element.scrollTop = top; });
  restore();
  const observer = new ResizeObserver(restore);
  places.forEach(([element]) => observer.observe(element));
  const events = ['pointerdown', 'wheel', 'keydown'] as const;
  const end = () => {
    observer.disconnect();
    events.forEach((name) => window.removeEventListener(name, end, true));
  };
  events.forEach((name) => window.addEventListener(name, end, true));
  return end;
}
