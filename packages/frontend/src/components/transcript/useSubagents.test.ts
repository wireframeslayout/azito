// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSubagents } from './useSubagents';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('does not poll while hidden and reads once when shown again', async () => {
  const agent = { id: 'a1', name: 'Agent', description: '', agentType: 'worker', model: null, status: 'unknown' as const, toolUseId: null, startedAtMs: null };
  const fetchList = vi.fn(async () => ({ status: 200, body: { sessionId: 's1', subagents: [agent] } }));
  const onParentChanged = vi.fn();
  const hook = renderHook(({ isVisible }) => useSubagents({ fetchList, sessionId: 's1', enabled: true, isVisible, onParentChanged }), {
    initialProps: { isVisible: false },
  });
  expect(fetchList).not.toHaveBeenCalled();

  hook.rerender({ isVisible: true });
  await act(async () => {});
  expect(fetchList).toHaveBeenCalledTimes(1);
  act(() => hook.result.current.select('a1'));
  expect(hook.result.current.selected?.id).toBe('a1');
  for (let i = 0; i < 3; i++) await act(async () => { vi.advanceTimersByTime(5_000); });
  expect(fetchList).toHaveBeenCalledTimes(4);

  hook.rerender({ isVisible: false });
  expect(hook.result.current.selected?.id).toBe('a1');
  for (let i = 0; i < 3; i++) await act(async () => { vi.advanceTimersByTime(5_000); });
  expect(fetchList).toHaveBeenCalledTimes(4);

  hook.rerender({ isVisible: true });
  await act(async () => {});
  expect(fetchList).toHaveBeenCalledTimes(5);
  expect(hook.result.current.selected?.id).toBe('a1');
});
