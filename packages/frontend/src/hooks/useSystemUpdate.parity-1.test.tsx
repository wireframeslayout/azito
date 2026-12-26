import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemUpdateProvider, useSystemUpdate } from './useSystemUpdate';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));

const reload = vi.fn();
let state: Record<string, unknown> | null;
let version: string;
const asked = (path: string) => mocks.api.mock.calls.filter(([p]) => p === path).length;
const done = (status: string) => ({ status, step: 'health-check', fromVersion: 'v1', toVersion: 'v2', completedAt: 'T1', steps: [] });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function open() {
  const view = renderHook(() => useSystemUpdate(), { wrapper: ({ children }: { children: ReactNode }) => <SystemUpdateProvider>{children}</SystemUpdateProvider> });
  await tick(0);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  state = null;
  version = 'v1';
  vi.stubGlobal('location', { ...window.location, reload });
  mocks.api.mockImplementation(async (path: string) => {
    if (path === '/system/update/progress') return { state, log: [] };
    if (path === '/health') return { version };
    return { status: 'up-to-date', channel: 'stable' };
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('更新中の画面', () => {
  it('P1034: 成功すると自動でページを読み直す', async () => {
    state = { ...done('running'), step: 'restart' };
    await open();
    version = 'v2';
    await tick(2000);
    expect(reload).not.toHaveBeenCalled();
    await tick(1500);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'failed'])('P1034: %s は閉じられ、同じ結果は次に開いても出さない', async (status) => {
    state = done(status);
    const first = await open();
    expect(first.result.current.showOverlay).toBe(true);
    act(() => first.result.current.dismissOverlay());
    expect(first.result.current.showOverlay).toBe(false);
    first.unmount();
    const second = await open();
    expect(second.result.current.showOverlay).toBe(false);
  });

  it('P1035: 更新の進行中にページを開いても、更新中の画面が出て続きを追う', async () => {
    state = { ...done('running'), step: 'download' };
    const view = await open();
    expect(view.result.current.showOverlay).toBe(true);
    state = { ...done('running'), step: 'verify' };
    await tick(2000);
    expect(view.result.current.progress?.state?.step).toBe('verify');
  });

  it('P1036: 更新の有無を1時間ごとに確認する', async () => {
    await open();
    expect(asked('/system/update/status')).toBe(1);
    await tick(3600000);
    expect(asked('/system/update/status')).toBe(2);
  });
});
