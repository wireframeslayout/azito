// How long reads are left alone after a provider asked for it.

/** No wait is longer, whatever was asked for. */
export const MAX_READ_HOLD_MS = 24 * 60 * 60_000;

export const readHoldUntil = (now: number, waitMs: number): string => new Date(now + Math.min(waitMs, MAX_READ_HOLD_MS)).toISOString();

/** A time farther off than any wait is of a clock that has since been set back: it holds nothing. */
export function isReadHeld(retryAt: string | null, now: number): boolean {
  if (retryAt === null) return false;
  const left = Date.parse(retryAt) - now;
  return left > 0 && left <= MAX_READ_HOLD_MS;
}
