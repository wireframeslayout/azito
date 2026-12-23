import { afterEach, expect, it, vi } from 'vitest';
import { REQUEST_TIMEOUT_MS, withRequestTimeout } from './requestTimeout';

afterEach(() => vi.useRealTimers());
const untilAborted = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));

it('aborts a request that does not answer in time', async () => {
  vi.useFakeTimers();
  const result = expect(withRequestTimeout(untilAborted)).rejects.toThrow('aborted');
  await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
  await result;
});
it('clears its timer when the request settles', async () => {
  vi.useFakeTimers();
  await withRequestTimeout(async () => 'ok');
  await expect(withRequestTimeout(async () => { throw new Error('down'); })).rejects.toThrow('down');
  expect(vi.getTimerCount()).toBe(0);
});
