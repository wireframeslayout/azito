/** The conversations that are on screen, so that what they show themselves is not notified as well. */
const shown = new Map<Element, number>();

/** The waiting items that are open on screen, by the keys of the notices that tell of them. */
const items = new Map<Element, readonly string[]>();
const itemListeners = new Set<() => void>();

/** Call with the element that shows a conversation; returns how to take it back. */
export function watchChat(sessionId: number, element: Element): () => void {
  shown.set(element, sessionId);
  return () => { shown.delete(element); };
}

/** Call with the element that shows an item; returns how to take it back. */
export function watchItem(keys: readonly string[], element: Element): () => void {
  items.set(element, keys);
  for (const listener of itemListeners) listener();
  return () => { items.delete(element); };
}

/** Told when an item comes on screen: a notice of it that is still up is taken down. */
export function onItemWatched(listener: () => void): () => void {
  itemListeners.add(listener);
  return () => { itemListeners.delete(listener); };
}

/**
 * True while the person can see one of these elements: the browser is in front and the element is displayed (a tab behind another
 * one, or a workspace behind a global page, is not).
 */
function isSeen(elements: Element[]): boolean {
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return false;
  // Where the browser cannot tell whether something is displayed, it is notified.
  return elements.some((element) => element.checkVisibility?.({ visibilityProperty: true }) ?? false);
}

export function isChatWatched(sessionId: number): boolean {
  return isSeen([...shown].filter(([, id]) => id === sessionId).map(([element]) => element));
}

export function isItemWatched(key: string): boolean {
  return isSeen([...items].filter(([, keys]) => keys.includes(key)).map(([element]) => element));
}
