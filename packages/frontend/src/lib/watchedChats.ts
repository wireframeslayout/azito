/** The conversations that are on screen, so that what they show themselves is not notified as well. */
const shown = new Map<Element, number>();

/** Call with the element that shows a conversation; returns how to take it back. */
export function watchChat(sessionId: number, element: Element): () => void {
  shown.set(element, sessionId);
  return () => { shown.delete(element); };
}

/**
 * True while the person can see this conversation: the browser is in front and an element of it is displayed (a tab behind another
 * one, or a workspace behind a global page, is not).
 */
export function isChatWatched(sessionId: number): boolean {
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return false;
  // Where the browser cannot tell whether something is displayed, it is notified.
  return [...shown].some(([element, id]) => id === sessionId && (element.checkVisibility?.({ visibilityProperty: true }) ?? false));
}
