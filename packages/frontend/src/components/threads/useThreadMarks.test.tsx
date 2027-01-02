// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RETRY_MS, useThreadMarks } from './useThreadMarks';

const call = vi.hoisted(() => vi.fn());
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: call }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../actions/useWaitingItems', () => ({ useOptionalActionStore: () => null }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => vi.fn() }));

const marks = { actions: [], subthreads: [] };
const failed = { status: 500, body: { error: 'broken' } };
const mount = () => renderHook(() => useThreadMarks({ threadId: 1, isVisible: true, readOnly: false, archived: false, tabs: { offer: vi.fn(), select: vi.fn() } }));
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('reads once more a little after a read that failed, and no more', async () => {
  call.mockResolvedValue(failed);
  const hook = mount();
  await pass(0);
  expect(call).toHaveBeenCalledTimes(1);
  await pass(RETRY_MS);
  expect(call).toHaveBeenCalledTimes(2);
  await pass(60_000);
  expect(call).toHaveBeenCalledTimes(2);
  expect(hook.result.current.marks).toBeNull();
});

it('has the marks where the second read succeeds', async () => {
  call.mockResolvedValueOnce(failed).mockResolvedValue({ status: 200, body: marks });
  const hook = mount();
  await pass(0);
  await pass(RETRY_MS);
  expect(hook.result.current.marks).toEqual(marks);
});
