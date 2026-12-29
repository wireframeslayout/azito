// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLoaded } from './useLoaded';

type Answer = { status: number; body: unknown };
let reads: Array<{ key: string; answer: (body: string) => Promise<void>; fail: () => Promise<void> }>;

beforeEach(() => { vi.useFakeTimers(); reads = []; });
afterEach(() => { vi.useRealTimers(); });

const load = (key = 'a') => renderHook(({ k }) => useLoaded<string>(k, () => new Promise<Answer>((resolve, reject) => {
  reads.push({
    key: k,
    answer: (body) => act(async () => { resolve({ status: 200, body }); }),
    fail: () => act(async () => { reject(new Error('offline')); }),
  });
})), { initialProps: { k: key } });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const refresh = (hook: ReturnType<typeof load>) => act(() => { hook.result.current.refresh(); });

it('reads once more after the answer, however often it was asked meanwhile', async () => {
  const hook = load();
  for (let i = 0; i < 5; i += 1) refresh(hook);
  expect(reads).toHaveLength(1);
  await reads[0].answer('one');
  expect(hook.result.current.data).toBe('one');
  expect(reads).toHaveLength(2);
  await reads[1].answer('two');
  expect(hook.result.current.data).toBe('two');
  await pass(60_000);
  expect(reads).toHaveLength(2);
});

it('reads again when an answer never comes, whether it was asked before or after the wait', async () => {
  const hook = load();
  refresh(hook);
  await pass(10_000);
  expect(reads).toHaveLength(2);
  await pass(10_000);
  refresh(hook);
  expect(reads).toHaveLength(3);
  await reads[2].answer('back');
  expect(hook.result.current).toMatchObject({ data: 'back', dataSeq: 3, loading: false, error: null });
});

it('takes a late answer on a slow line, and none that is older than the one shown', async () => {
  const hook = load();
  refresh(hook);
  await pass(10_000);
  await reads[0].answer('late');
  expect(hook.result.current).toMatchObject({ data: 'late', loading: false });
  refresh(hook);
  await pass(10_000);
  expect(reads).toHaveLength(3);
  await reads[2].answer('newest');
  await reads[1].answer('older');
  await reads[0].fail();
  expect(hook.result.current).toMatchObject({ data: 'newest', error: null });
});

it('drops the answers of the key before, and reads the next one at once', async () => {
  const hook = load('a');
  refresh(hook);
  hook.rerender({ k: 'b' });
  expect(reads.map((r) => r.key)).toEqual(['a', 'b']);
  await reads[0].answer('of a');
  expect(hook.result.current).toMatchObject({ data: null, loading: true });
  await reads[1].answer('of b');
  expect(hook.result.current.data).toBe('of b');
  await pass(60_000);
  expect(reads).toHaveLength(2);
});

it('does nothing after it is gone', async () => {
  const hook = load();
  refresh(hook);
  hook.unmount();
  await pass(60_000);
  await reads[0].answer('late');
  expect(reads).toHaveLength(1);
});
