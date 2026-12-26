import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWindowActions } from './useWindowActions';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));

const refresh = vi.fn();
const closeTab = vi.fn();
const togglePin = vi.fn();
const reconnect = vi.fn();
const tabs = [{ id: 'terminal:local::w7.1', type: 'terminal', serverName: 'local', target: 's:w.1', terminalRef: { kind: 'windowId', serverName: 'local', windowId: 7, pane: 1 } }];
const setup = (list: unknown[] = tabs) => renderHook(() => useWindowActions('1', refresh, {
  showContextMenu: vi.fn(), showContextMenuAt: vi.fn(), findTaskByTarget: () => null, openTask: vi.fn(),
  tabs: list as never, closeTab, togglePin, reconnectWindow: reconnect,
}));
const win = { id: 7, serverName: 'local', tmuxTarget: 's:w' };
const extra = { online: true, windowName: 'w', paneTarget: 's:w.1', paneOrdinal: 1, paneTitle: 'pane' };
const calls = () => mocks.api.mock.calls.map(([path, o]) => [(o as RequestInit | undefined)?.method, path, (o as RequestInit | undefined)?.body]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.api.mockResolvedValue({ ok: true });
});

describe('tab and window menu operations', () => {
  it('P0259: タブのメニューからピンで留める／ピンを外すと togglePin が呼ばれる', () => {
    const view = setup();
    view.result.current.getTabMenuItems(tabs[0].id).find((i) => i.label === 'windows.pinTab')!.onClick!();
    expect(togglePin).toHaveBeenCalledWith(tabs[0].id);
    const pinned = setup([{ ...tabs[0], pinned: true }]);
    expect(pinned.result.current.getTabMenuItems(tabs[0].id).map((i) => i.label)).toContain('windows.unpinTab');
  });

  it('P0260: タブのメニューの「タブを閉じる」でそのタブを閉じる', () => {
    const view = setup();
    view.result.current.getTabMenuItems(tabs[0].id).find((i) => i.label === 'windows.closeTab')!.onClick!();
    expect(closeTab).toHaveBeenCalledWith(tabs[0].id);
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('P0277: 眠っている窓は「復帰」、資源不足なら警告を出し、続行すると force で再起動して端末をつなぎ直す', async () => {
    mocks.api
      .mockResolvedValueOnce({ error: 'insufficient_resources', resources: { ok: false, reasons: ['memory'] } })
      .mockResolvedValue({ tmuxTarget: 's:w2' });
    const view = setup();
    const item = view.result.current.getWindowMenuItems({ ...win, sleeping: true, windowType: 'agent', agentSessionId: 'x' } as never, { ...extra, online: false })
      .find((i) => i.label === 'common:terminal.wake')!;
    expect(item).toBeDefined();
    await act(async () => { item.onClick!(); });
    expect(view.result.current.respawnResourceWarning).not.toBeNull();
    await act(async () => { view.result.current.respawnResourceWarning!.retry(); });
    expect(calls()).toEqual([
      ['POST', '/windows/7/respawn', '{"force":false}'],
      ['POST', '/windows/7/respawn', '{"force":true}'],
    ]);
    expect(reconnect).toHaveBeenCalledWith({ serverName: 'local', windowId: 7, tmuxTarget: 's:w2' });
  });

  it('P0280: 「ペインを削除」は確認のあと DELETE を送り、そのペインのタブを閉じる', async () => {
    const view = setup();
    const item = view.result.current.getWindowMenuItems({ ...win, muxRef: { kind: 'misao' } } as never, extra).find((i) => i.label === 'windows.deletePane')!;
    expect(item.danger).toBe(true);
    await act(async () => { item.onClick!(); });
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => { await view.result.current.confirmDialog!.onConfirm(); });
    expect(calls()).toEqual([['DELETE', '/windows/7/panes/1', undefined]]);
    expect(closeTab).toHaveBeenCalledWith(tabs[0].id);
    expect(refresh).toHaveBeenCalled();
  });

  it('P0281: 「ウィンドウを削除」は確認のあと kill を送り、関係するタブも閉じる', async () => {
    const view = setup();
    await act(async () => { void view.result.current.handleDeleteWindow('local', 's:w', 7); });
    expect(mocks.api).not.toHaveBeenCalled();
    await act(async () => { await view.result.current.confirmDialog!.onConfirm(); });
    expect(calls()).toEqual([['DELETE', '/windows/7/kill', undefined]]);
    expect(closeTab).toHaveBeenCalledWith(tabs[0].id);
  });
});
