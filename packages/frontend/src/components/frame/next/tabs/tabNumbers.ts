// What names a tab in the history entry: its key can hold a path, which is not to be left there.

/** Grows over reloads too: a number that went with a closed tab is not given again. */
let last = 0;

export function nextTabNo(): number {
  last = Math.max(last + 1, Date.now());
  return last;
}

/** A saved number: none given from here on is the same or under it (the clock may have gone back). */
export function noteTabNo(no: number): void {
  last = Math.max(last, no);
}

export const isTabNo = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/** The tab that is always there has the same number at every load, saved or not: negative, so no other has it. */
export const fixedTabNo = (threadId: number): number => -threadId;
