/** The terminals that are on screen, in whichever pane: what one of them shows is not announced as finished. */
import { isWatchedWindow } from './isWatched';

const shown = new Map<Element, string>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

/** Call with the element that shows a terminal and its tab id; returns how to take it back. */
export function watchTerminal(tabId: string, element: Element): () => void {
  shown.set(element, tabId);
  changed();
  return () => {
    shown.delete(element);
    changed();
  };
}

export function subscribeWatchedTerminals(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Another number after every change of what is shown. */
export const watchedTerminalsVersion = (): number => version;

/** True while an element showing this window is displayed. The browser being in front is for the caller to know. */
export function isTerminalShown(serverName: string, target: string, windowId?: number): boolean {
  // Where the browser cannot tell whether something is displayed, it is notified.
  return [...shown].some(([element, tabId]) => (element.checkVisibility?.({ visibilityProperty: true }) ?? false)
    && isWatchedWindow(true, tabId, null, serverName, target, windowId));
}
