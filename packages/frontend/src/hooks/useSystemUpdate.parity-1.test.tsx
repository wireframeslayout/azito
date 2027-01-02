import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemUpdateProvider, useSystemUpdate } from './useSystemUpdate';

const mocks = vi.hoisted(() => ({ api: vi.fn(), apiWithStatus: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: mocks.apiWithStatus }));

const reload = vi.fn();
let state: Record<string, unknown> | null;
let version: string;
const asked = (path: string) => mocks.api.mock.calls.filter(([p]) => p === path).length;
const done = (status: string) => ({ status, step: 'health-check', fromVersion: 'v1', toVersion: 'v2', startedAt: 'T0', completedAt: 'T1', steps: [] });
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
  mocks.apiWithStatus.mockImplementation(async (path: string, options?: unknown) => {
    const body = await mocks.api(path, options);
    return { status: (body as { started?: boolean }).started ? 202 : 409, body };
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('更新中の画面', () => {
  it('P1034: 新しい health でも progress success まで完了を作らず、読み直しをまたいで一度だけ出す', async () => {
    state = { ...done('running'), step: 'restart' };
    await open();
    version = 'v2';
    await tick(2000);
    expect(reload).not.toHaveBeenCalled();
    expect(asked('/health')).toBe(0);
    expect(state).toMatchObject({ status: 'running', step: 'restart' });
    state = done('success');
    await tick(2000);
    expect(reload).not.toHaveBeenCalled();
    await tick(1500);
    expect(reload).toHaveBeenCalledTimes(1);
    expect((await open()).result.current.view).toBeNull();
  });

  it('progress が running のあと failed なら失敗を一度表示する', async () => {
    state = { ...done('running'), step: 'restart' };
    const view = await open();
    version = 'v2';
    await tick(2000);
    state = { ...done('failed'), error: 'rolled back' };
    await tick(2000);
    expect(view.result.current.progress?.state?.status).toBe('failed');
    expect(view.result.current.view).not.toBeNull();
    view.unmount();
    expect((await open()).result.current.view).toBeNull();
  });

  it('旧版のままでも progress の failed を表示する', async () => {
    state = { ...done('running'), step: 'health-check' };
    const view = await open();
    state = { ...done('failed'), error: 'rolled back' };
    await tick(2000);
    expect(version).toBe('v1');
    expect(view.result.current.view).not.toBeNull();
    expect(view.result.current.progress?.state?.status).toBe('failed');
  });

  it('11 分進まなければ版を示して結果確認不能にする', async () => {
    state = { ...done('running'), step: 'health-check' };
    const view = await open();
    await tick(11 * 60 * 1000);
    expect(view.result.current.view?.kind).toBe('unconfirmed');
    expect(view.result.current.view).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it('ハブに接続できなくても5分で確認不能を表示し、再接続した完了結果を反映する', async () => {
    state = { ...done('running'), step: 'restart' };
    const view = await open();
    let disconnected = true;
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/system/update/progress') {
        if (disconnected) throw new Error('hub unreachable');
        return { state, log: [] };
      }
      if (path === '/health') return { version };
      return { status: 'up-to-date', channel: 'stable' };
    });
    await tick(11 * 60 * 1000);
    expect(view.result.current.view?.kind).toBe('unconfirmed');
    expect(view.result.current.view).not.toBeNull();

    disconnected = false;
    state = done('failed');
    await tick(2000);
    expect(view.result.current.view?.kind).not.toBe('unconfirmed');
    expect(view.result.current.progress?.state?.status).toBe('failed');
  });

  it('6分進行したあとの一度の接続失敗では確認不能を出さない', async () => {
    state = { ...done('running'), step: 'download' };
    const view = await open();
    await tick(4 * 60 * 1000 + 58_000);
    state = { ...done('running'), step: 'verify' };
    await tick(62_000);
    expect(view.result.current.view?.kind).not.toBe('unconfirmed');
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/system/update/progress') throw new Error('temporary disconnect');
      if (path === '/health') return { version };
      return { status: 'up-to-date', channel: 'stable' };
    });
    await tick(2000);
    expect(view.result.current.view?.kind).not.toBe('unconfirmed');
  });

  it('進捗が6分以上かかるダウンロード中は確認不能を出さない', async () => {
    state = { ...done('running'), step: 'download' };
    const view = await open();
    await tick(6 * 60 * 1000);
    expect(view.result.current.view?.kind).not.toBe('unconfirmed');
  });

  it('確認不能を閉じた後に届く失敗結果は表示する', async () => {
    state = { ...done('running'), step: 'health-check' };
    const view = await open();
    await tick(11 * 60 * 1000);
    expect(view.result.current.view?.kind).toBe('unconfirmed');
    act(() => view.result.current.dismissOverlay());
    state = done('failed');
    await tick(2000);
    expect(view.result.current.progress?.state?.status).toBe('failed');
    expect(view.result.current.view).not.toBeNull();
  });

  it.each(['download', 'restart'])('%s の途中で progress が消えたら、成功は作らず「新しい版で動いています」を出す', async (step) => {
    state = { ...done('running'), step };
    const view = await open();
    state = null;
    version = 'v2';
    await tick(2000);
    await tick(0);
    // The screen makes no success up: the record stays empty.
    expect(view.result.current.progress?.state).toBeNull();
    expect(view.result.current.view?.kind).toBe('new-version');
    expect(view.result.current.reloading).toBe(true);
  });

  it('progress が消えて版も変わっていなければ、結果を確かめられないと出す', async () => {
    state = { ...done('running'), step: 'restart' };
    const view = await open();
    state = null;
    await tick(2000);
    await tick(30_000);
    expect(view.result.current.view?.kind).toBe('unconfirmed');
    expect(view.result.current.reloading).toBe(false);
  });

  it.each(['success', 'failed'])('P1034: %s は閉じられ、同じ結果は次に開いても出さない', async (status) => {
    state = done(status);
    version = status === 'success' ? 'v2' : 'v1';
    if (status === 'success') localStorage.setItem('azito-update-watched', 'v2:T0');
    const first = await open();
    expect(first.result.current.view).not.toBeNull();
    act(() => first.result.current.dismissOverlay());
    expect(first.result.current.view).toBeNull();
    first.unmount();
    const second = await open();
    expect(second.result.current.view).toBeNull();
  });

  it.each(['success', 'failed'])('%s は一度出れば、閉じずに読み直しても出さない', async (status) => {
    state = done(status);
    version = status === 'success' ? 'v2' : 'v1';
    if (status === 'success') localStorage.setItem('azito-update-watched', 'v2:T0');
    const first = await open();
    expect(first.result.current.view).not.toBeNull();
    first.unmount();
    expect((await open()).result.current.view).toBeNull();
  });

  it('完了の直後に health が読めなくても、聞き直して完了を出す', async () => {
    state = { ...done('running'), step: 'health-check' };
    const view = await open();
    let unreadable = 2;
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/system/update/progress') return { state, log: [] };
      if (path === '/health') {
        if (unreadable-- > 0) throw new Error('not yet');
        return { version: 'v2' };
      }
      return { status: 'up-to-date', channel: 'stable' };
    });
    state = done('success');
    await tick(2000);
    await tick(6000);
    expect(view.result.current.view?.kind).toBe('success');
  });

  it('記録は成功なのに版が変わらなければ、確認できないと出す', async () => {
    state = { ...done('running'), step: 'health-check' };
    const view = await open();
    state = done('success');
    await tick(2000);
    await tick(30_000);
    expect(view.result.current.view?.kind).toBe('unconfirmed');
  });

  it('前の版に戻したあとは、完了を出さない', async () => {
    state = done('success');
    version = 'v1';
    expect((await open()).result.current.view).toBeNull();
  });

  it('更新を見ていないブラウザーでは、保存された成功状態を完了通知にしない', async () => {
    state = done('success');
    version = 'v2';
    expect((await open()).result.current.view).toBeNull();
  });

  it('更新開始を送ったブラウザーは、再読込をまたいで完了通知を出す', async () => {
    state = { ...done('running'), step: 'download' };
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/system/update/progress') return { state, log: [] };
      if (path === '/system/update') return { started: true };
      if (path === '/health') return { version };
      return { status: 'up-to-date', channel: 'stable' };
    });
    const view = await open();
    await act(async () => { await view.result.current.startUpdate(); });
    expect(localStorage.getItem('azito-update-watched')).toBe('v2:T0');
    state = done('success');
    version = 'v2';
    await tick(2000);
    expect(view.result.current.view).not.toBeNull();
  });

  it('見えていないあいだに出た結果は、見たことにしない', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    state = done('failed');
    (await open()).unmount();
    visibility.mockReturnValue('visible');
    expect((await open()).result.current.view).not.toBeNull();
    visibility.mockRestore();
  });

  it('読み直す予定が無ければ、読み直し中とは言わない', async () => {
    state = done('success');
    version = 'v2';
    localStorage.setItem('azito-update-watched', 'v2:T0');
    const view = await open();
    expect(view.result.current.view).not.toBeNull();
    expect(view.result.current.reloading).toBe(false);
  });

  it('P1035: 更新中に開いた別タブも終わりを一度表示する', async () => {
    state = { ...done('running'), step: 'download' };
    const view = await open();
    expect(view.result.current.view).not.toBeNull();
    state = { ...done('running'), step: 'verify' };
    await tick(2000);
    expect(view.result.current.progress?.state?.step).toBe('verify');
    state = done('success');
    version = 'v2';
    await tick(2000);
    expect(view.result.current.view).not.toBeNull();
  });

  it('P1036: 更新の有無を1時間ごとに確認する', async () => {
    await open();
    expect(asked('/system/update/status')).toBe(1);
    await tick(3600000);
    expect(asked('/system/update/status')).toBe(2);
  });
});
