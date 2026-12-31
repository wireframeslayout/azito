import type { WatchReadOptions } from './types';

export const watchInit = ({ signal, noRedirect }: WatchReadOptions): RequestInit => ({
  ...(signal && { signal }),
  ...(noRedirect && { redirect: 'manual' as const }),
});

/**
 * How long a refusal asks to be waited out, or null when it says nothing. `prefix` names the provider's rate limit headers:
 * the reset is a time in seconds, which counts only once nothing is left.
 */
export function retryAfterMs(headers: Headers, prefix: 'x-ratelimit' | 'ratelimit', now = Date.now()): number | null {
  const after = Number(headers.get('retry-after') ?? Number.NaN);
  if (Number.isFinite(after)) return Math.max(0, after * 1000);
  if (headers.get(`${prefix}-remaining`) !== '0') return null;
  const reset = Number(headers.get(`${prefix}-reset`) ?? Number.NaN);
  return Number.isFinite(reset) ? Math.max(0, reset * 1000 - now) : null;
}
