import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useTabPersistence } from './useTabPersistence';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); mocks.api.mockResolvedValue({ ok: true }); });
const tabs = () => renderHook(() => useTabPersistence('parity'));
const open = (view: ReturnType<typeof tabs>, names: string[]) => {
  for (const name of names) {
    act(() => view.result.current.openServer(name));
    act(() => view.result.current.togglePin(`server:${name}`));
  }
};

it('P0254: ブラウザのタブを閉じると、サーバー側のグループも閉じる', async () => {
  const view = tabs();
  act(() => view.result.current.openBrowser('local', 'g1'));
  const id = view.result.current.tabs[0].id;
  await act(async () => { await view.result.current.closeTab(id); });
  expect(mocks.api).toHaveBeenCalledWith('/browser/close-group', { method: 'POST', body: JSON.stringify({ server: 'local', group: 'g1' }) });
  expect(view.result.current.tabs).toEqual([]);
});

it('P0255: 開いたタブと選んでいたタブを次に開くと復元し、入力フォームのタブは残さない', () => {
  const first = tabs();
  open(first, ['a', 'b']);
  act(() => first.result.current.openUnitForm({ mode: 'create' }));
  act(() => first.result.current.setActiveTabId('server:a'));
  first.unmount();
  const next = tabs();
  expect(next.result.current.tabs.map((t) => t.id)).toEqual(['server:a', 'server:b']);
  expect(next.result.current.activeTabId).toBe('server:a');
});

it('P0261: 並べ替えた順は記憶される', () => {
  const first = tabs();
  open(first, ['a', 'b', 'c']);
  act(() => first.result.current.reorderTab(2, 0));
  first.unmount();
  expect(tabs().result.current.tabs.map((t) => t.id)).toEqual(['server:c', 'server:a', 'server:b']);
});

it('P0262: チャットのタブは題名があればその名、無ければ「チャット」で開く', () => {
  const view = tabs();
  act(() => { view.result.current.openChat(1, 5); });
  expect(view.result.current.tabs.map((t) => [t.id, t.label])).toEqual([['chat:5', 'tab.labels.chat']]);
  act(() => { view.result.current.openChat(1, 6, '調べもの'); });
  expect(view.result.current.tabs.map((t) => [t.id, t.label])).toEqual([['chat:6', '調べもの']]);
});
