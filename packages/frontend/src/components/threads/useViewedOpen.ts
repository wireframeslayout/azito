// The thread looked at shows what waits in it without being asked. Not saved: what a person opens and folds is.

interface Viewed {
  /** The thread at the top looked at now, or last. */
  threadId: number | null;
  /** It had something waiting, and was shown open. */
  opened: boolean;
  /** The person folded it: so it stays until another thread is looked at. */
  folded: boolean;
}

/** One for every list on screen, and for the one drawn anew on coming back to it (a narrow screen's). */
let viewed: Viewed = { threadId: null, opened: false, folded: false };

interface ViewedOpen {
  /** The thread to be shown open on top of those the person opened. */
  opened: number | null;
  /** The person opened or folded a row. */
  toggled: (threadId: number, isOpen: boolean) => void;
}

/**
 * `threadId`: the thread looked at (null: none, which forgets nothing). `held`: rows are not to move under the pointer,
 * so what begins to wait then opens nothing yet; looking at another thread does, being the person's own doing.
 */
export function useViewedOpen(threadId: number | null, waits: boolean, held: boolean): ViewedOpen {
  // The same for the same input, so it can be noted while drawing.
  if (threadId !== null && threadId !== viewed.threadId) viewed = { threadId, opened: waits, folded: false };
  else if (threadId !== null && waits && !held) viewed = { ...viewed, opened: true };
  return {
    opened: threadId !== null && viewed.opened && !viewed.folded ? threadId : null,
    toggled: (id, isOpen) => {
      if (id === viewed.threadId) viewed = { ...viewed, folded: !isOpen };
    },
  };
}
