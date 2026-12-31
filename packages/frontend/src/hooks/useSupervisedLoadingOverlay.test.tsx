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
