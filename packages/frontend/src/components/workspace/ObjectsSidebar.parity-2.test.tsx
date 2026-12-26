import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import ObjectsSidebar from './ObjectsSidebar';
import type { ContextMenuItem } from '../ContextMenu';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ windowIndicator: () => null, activityStatus: () => 'idle', findFinished: () => undefined }) }));
vi.mock('../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); mocks.api.mockResolvedValue({ ok: true }); });

const taskWindow = { id: 8, ownerType: 'task', taskId: 3, serverName: 'local', tmuxTarget: 'main:1', windowType: 'agent', label: 'build' };
const tasks = [{ id: 3, title: 'the task', status: 'in_progress', unitId: 2, windows: [taskWindow] }];
const sessionData = { local: [{ name: 'main', windows: [{ index: 1, name: 'w', windowId: 8, ref: '{"kind":"tmux","workspace":"main","window":"w"}', panes: [{ index: 0, ordinal: 1, title: '', command: 'sh', active: true }] }] }] };

function view(over: Record<string, unknown> = {}) {
  let menu: ContextMenuItem[] = [];
  const props = {
    project: { id: 1, name: 'p', windows: [] }, sessionData, activeTabId: null, mobile: false, projectServers: [{ serverName: 'local' }],
    connectPane: vi.fn(), showWindowContextMenu: vi.fn(), onOpenAddWindow: vi.fn(), onOpenQuickAdd: vi.fn(), agentDefsLoading: false, agentDefsError: null,
    onCloseMobileSidebar: vi.fn(), tasks, browserGroups: {}, browserErrors: {}, refreshBrowserGroups: vi.fn(), browserGroupsLoaded: true,
    browserCapableServerNames: ['local'], tabs: [], closeTab: vi.fn(), openBrowser: vi.fn(), openTask: vi.fn(),
    showContextMenu: (_e: unknown, items: ContextMenuItem[]) => { menu = items; }, showContextMenuAt: vi.fn(), onCapturePanes: vi.fn(), onStopOperation: vi.fn(),
    ...over,
  };
  render(<ObjectsSidebar {...props as any} />);
  return { props, menu: () => menu, item: (label: string) => menu.find((i) => i.label === label)! };
}
const openTaskMenu = () => fireEvent.contextMenu(screen.getByText('#3').closest('.row-hover')!);
const groups = { local: [{ groupId: 'g1', pageCount: 2, urls: ['https://site.invalid/a'] }] };

it('P0177: タスクの窓の右クリックの「ペインをキャプチャ」でその窓を取り込む', async () => {
  const v = view();
  openTaskMenu();
  await act(async () => { await v.item('windows.capturePanes').onClick(); });
  expect(v.props.onCapturePanes).toHaveBeenCalledWith(8);
});

it('P0178: 実行中のタスクの窓の右クリックで、赤い「オペレーションを停止」がそのタスクを止める', async () => {
  const v = view();
  openTaskMenu();
  expect(v.item('objects.stopOperation').danger).toBe(true);
  await act(async () => { await v.item('objects.stopOperation').onClick(); });
  expect(v.props.onStopOperation).toHaveBeenCalledWith(2, 3);
});

it('P0181: ブラウザの区分の「+」か「ブラウザを開く」でサーバーのブラウザを開く', () => {
  const v = view();
  const buttons = screen.getAllByRole('button', { name: 'objects.openBrowser' });
  expect(buttons).toHaveLength(2);
  for (const button of buttons) fireEvent.click(button);
  expect(v.props.openBrowser).toHaveBeenCalledTimes(2);
  expect(v.props.openBrowser).toHaveBeenLastCalledWith('local', undefined);
});

it('P0181: サーバーが複数なら選んでから開く', () => {
  const v = view({ browserCapableServerNames: ['local', 'remote'] });
  fireEvent.click(screen.getAllByRole('button', { name: 'objects.openBrowser' })[0]);
  expect(v.props.openBrowser).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('remote'));
  expect(v.props.openBrowser).toHaveBeenCalledWith('remote', undefined);
});

it('P0596: 共有ブラウザを URL・ページ数・サーバー名・ID で一覧する', () => {
  view({ browserGroups: groups });
  const row = screen.getByText('local · g1').closest('[role="button"]')!;
  expect(row).toHaveTextContent('site.invalid/a');
  expect(screen.getByLabelText('objects.browserPages')).toHaveTextContent('2');
});

it('P0597: 一覧の行はクリック・Enter・Space で共有ブラウザを開き、開いているものは強調する', () => {
  const v = view({ browserGroups: groups, activeTabId: 'browser:local/g1' });
  const row = screen.getByText('local · g1').closest('[role="button"]')!;
  expect(row.className).toContain('row-selected');
  fireEvent.click(row);
  fireEvent.keyDown(row, { key: 'Enter' });
  fireEvent.keyDown(row, { key: ' ' });
  expect(v.props.openBrowser.mock.calls as unknown[]).toEqual([['local', 'g1'], ['local', 'g1'], ['local', 'g1']]);
});

it('P0598: 一覧の行は右クリックと長押しでメニューを出す', () => {
  vi.useFakeTimers();
  const v = view({ browserGroups: groups });
  const row = screen.getByText('local · g1').closest('[role="button"]')!;
  fireEvent.contextMenu(row);
  const labels = ['objects.openInTab', 'objects.copyUrl', 'objects.closeGroupAction'];
  expect(v.menu().map((i) => i.label).filter(Boolean)).toEqual(labels);
  fireEvent.touchStart(row, { touches: [{ clientX: 1, clientY: 2 }] });
  act(() => { vi.advanceTimersByTime(600); });
  expect((v.props.showContextMenuAt as ReturnType<typeof vi.fn>).mock.calls[0][2].map((i: ContextMenuItem) => i.label).filter(Boolean)).toEqual(labels);
  vi.useRealTimers();
});

it('P0599: × は共有ブラウザを閉じる（タブが開いていればタブを閉じる）', async () => {
  const v = view({ browserGroups: groups });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'objects.closeBrowserGroup' })); });
  expect(mocks.api).toHaveBeenCalledWith('/browser/close-group', { method: 'POST', body: JSON.stringify({ server: 'local', group: 'g1' }) });
  expect(v.props.refreshBrowserGroups).toHaveBeenCalled();
  expect(v.props.openBrowser).not.toHaveBeenCalled();
});

it('P0600: 状態を取れないサーバーはお知らせと「再試行」を出す', () => {
  const v = view({ browserErrors: { local: 'no answer' } });
  expect(screen.getByText('objects.browserError')).toBeInTheDocument();
  expect(screen.getByText('local: no answer')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'objects.retry' }));
  expect(v.props.refreshBrowserGroups).toHaveBeenCalled();
});
