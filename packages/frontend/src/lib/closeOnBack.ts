// What is open over the screen and can be closed (sheets, dialogs), for the one place that lets "back" close them
// (`useBackCloses`). Kept outside React: a dialog may be drawn outside the frame that asks for this.

export interface Closable {
  /** `false`: it cannot be closed just now, and stays. */
  close(): boolean | void;
}

interface Watcher {
  opened(item: Closable): void;
  closed(item: Closable): void;
}

const openNow = new Set<Closable>();
let watcher: Watcher | null = null;

export const isOpen = (item: Closable): boolean => openNow.has(item);
export const isAnythingOpen = (): boolean => openNow.size > 0;

/** Returns what takes it off the list again. */
export function addClosable(item: Closable): () => void {
  openNow.add(item);
  watcher?.opened(item);
  return () => {
    openNow.delete(item);
    watcher?.closed(item);
  };
}

export function watchClosables(next: Watcher): () => void {
  watcher = next;
  // What was open already, as a screen narrowed with a dialog up.
  openNow.forEach((item) => next.opened(item));
  return () => { if (watcher === next) watcher = null; };
}
