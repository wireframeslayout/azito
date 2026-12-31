// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ api }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: vi.fn() }));

import { useSupervisedLoadingOverlay } from './useSupervisedLoadingOverlay';

beforeEach(() => {
  vi.useFakeTimers();
  api.mockResolvedValue({ supervised: true, ready: false, childCommand: 'claude' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('does not ask pane-loading-state for a terminal without a supervisor', async () => {
  const { result } = renderHook(() => useSupervisedLoadingOverlay('local', 'session:1.1', undefined, false));
  await act(async () => { await Promise.resolve(); });
  expect(api).not.toHaveBeenCalled();
  act(() => result.current.markConnected());
  expect(result.current.fadingOut).toBe(true);
});

it('keeps the readiness request and launching overlay for a supervised terminal', async () => {
  const { result } = renderHook(() => useSupervisedLoadingOverlay('local', 'session:1.1', undefined, true));
  await act(async () => { await Promise.resolve(); });
  expect(api).toHaveBeenCalledWith('/windows/pane-loading-state?server_name=local&tmux_target=session%3A1.1');
  act(() => result.current.markConnected());
  expect(result.current.phase).toBe('launching');
  expect(result.current.agentToken).toBe('claude');
});

it('does not cover a connected shell again when a late window listing marks it supervised', async () => {
  const { result, rerender } = renderHook(({ supervised }) => useSupervisedLoadingOverlay('local', 'session:1.1', undefined, supervised), {
    initialProps: { supervised: false },
  });
  act(() => result.current.markConnected());
  expect(result.current.fadingOut).toBe(true);
  rerender({ supervised: true });
  await act(async () => { await Promise.resolve(); });
  expect(result.current.fadingOut).toBe(true);
  expect(result.current.mounted).toBe(true);
  expect(result.current.phase).toBe('connecting');
});

it('does not restart the launch cover when the supervised flag changes after a connected shell starts claude', async () => {
  const { result, rerender } = renderHook(({ supervised }) => useSupervisedLoadingOverlay('local', 'session:1.1', undefined, supervised), {
    initialProps: { supervised: true },
  });
  await act(async () => { await Promise.resolve(); });
  act(() => result.current.markConnected());
  expect(result.current.phase).toBe('launching');
  rerender({ supervised: false });
  expect(result.current.fadingOut).toBe(true);
  expect(result.current.phase).toBe('launching');
});

const overlay = (first: { target?: string; supervised: boolean }) => renderHook(
  ({ target = 'session:1.1', supervised }: { target?: string; supervised: boolean }) => useSupervisedLoadingOverlay('local', target, undefined, supervised),
  { initialProps: first },
);
const settled = () => act(async () => { await Promise.resolve(); });

it('still uncovers the terminal when the flag changes while the timeout is shown', async () => {
  const { result, rerender } = overlay({ supervised: true });
  await settled();
  act(() => result.current.markConnected());
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(result.current.phase).toBe('timeout');
  rerender({ supervised: false });
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(result.current.fadingOut).toBe(true);
});

it('keeps the first deadline when the flag changes before the first byte', async () => {
  const { result, rerender } = overlay({ supervised: false });
  act(() => { vi.advanceTimersByTime(6_000); });
  rerender({ supervised: true });
  await settled();
  act(() => result.current.markConnected());
  expect(result.current.phase).toBe('launching');
  act(() => { vi.advanceTimersByTime(4_000); });
  expect(result.current.phase).toBe('timeout');
});

it('leaves no timer behind an unmounted terminal, and starts anew for another pane', async () => {
  const { result, rerender, unmount } = overlay({ supervised: true });
  await settled();
  act(() => result.current.markConnected());
  rerender({ target: 'session:2.1', supervised: true });
  await settled();
  expect(result.current.phase).toBe('connecting');
  expect(result.current.fadingOut).toBe(false);
  act(() => result.current.markConnected());
  expect(result.current.phase).toBe('launching');
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
