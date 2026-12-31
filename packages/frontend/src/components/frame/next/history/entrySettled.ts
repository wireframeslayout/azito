// Who writes something more on a history entry waits until the tabs have been written there. The order is by this promise,
// not by time: `useTabHistory` says when the entry holds what is on screen.

const waiting = new Set<() => void>();
let check: (() => void) | null = null;

/**
 * Runs `run` once, when the entry holds what is on screen; returns what calls it off. It is looked at after the effects
 * of this draw have run, so that the tabs they tell of are counted.
 */
export function whenEntrySettled(run: () => void): () => void {
  waiting.add(run);
  queueMicrotask(() => check?.());
  return () => { waiting.delete(run); };
}

/** The entry holds what is on screen. */
export function settleEntry(): void {
  const now = [...waiting];
  waiting.clear();
  now.forEach((run) => run());
}

/** `look` looks at the entry again, and calls `settleEntry` if it is settled. */
export function setEntryCheck(look: () => void): () => void {
  check = look;
  return () => { if (check === look) check = null; };
}
