import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useWindowActions } from './useWindowActions';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const tab = (windowId: number, pane: number) => ({ id: `terminal:local::w${windowId}.${pane}`, type: 'terminal', serverName: 'local', target: `w${windowId}`, terminalRef: { kind: 'windowId', serverName: 'local', windowId, pane } });

it('P0337: ウィンドウやペインを削除すると、開いていたタブを閉じる', async () => {
  mocks.api.mockResolvedValue({ ok: true });
  const closeTab = vi.fn();
  const tabs = [tab(7, 1), tab(7, 2), tab(9, 1)] as never;
  const { result } = renderHook(() => useWindowActions('1', vi.fn(), { showContextMenu: vi.fn(), showContextMenuAt: vi.fn(), findTaskByTarget: () => null, openTask: vi.fn(), tabs, closeTab }));
  const menu = result.current.getWindowMenuItems({ id: 7, serverName: 'local', tmuxTarget: 's:w', muxRef: { kind: 'misao', workspace: 's', window: 'w_1' } }, { online: true, windowName: 'w', paneTarget: 's:w.2', paneOrdinal: 2, paneTitle: 'pane' });
  act(() => { void menu.find((item) => item.label === 'windows.deletePane')!.onClick(); });
  await act(async () => { await result.current.confirmDialog!.onConfirm(); });
  expect(closeTab.mock.calls).toEqual([['terminal:local::w7.2']]);
  closeTab.mockClear();
  await act(async () => { await result.current.handleDeleteWindow('local', 's:w', 7); });
  await act(async () => { await result.current.confirmDialog!.onConfirm(); });
  expect(closeTab.mock.calls).toEqual([['terminal:local::w7.1'], ['terminal:local::w7.2']]);
});
