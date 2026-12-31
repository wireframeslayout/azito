import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { TerminalContainer } from './TerminalContainer';
import { HotkeyProvider } from '../hooks/useHotkeys';
import { ToastProvider } from '../hooks/useToast';

const mocks = vi.hoisted(() => ({ api: vi.fn(), xterm: { props: {} as any, mounts: 0 } }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, values?: { reasons?: string }) => (values?.reasons ? `${key}: ${values.reasons}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('./XTermView', async () => {
  const { forwardRef, useEffect } = await import('react');
  return { default: forwardRef((props: any, _ref) => {
    mocks.xterm.props = props;
    useEffect(() => { mocks.xterm.mounts += 1; }, []);
    return <div data-testid="xterm" />;
  }) };
});
vi.mock('./WindowStatusDropdown', async (importOriginal) => ({ ...await importOriginal<typeof import('./WindowStatusDropdown')>(), WindowStatusDropdown: () => null }));
vi.mock('./chat/ChatReturnButton', () => ({ default: () => null }));
vi.mock('./messages/panel/useMessagingView', () => ({ useMessagingView: () => ({ button: null, menuItem: null, dialog: null }) }));
vi.mock('./transcript/WindowChatPanel', () => ({ default: () => null }));
vi.mock('../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 'local', defaultMux: 'tmux' }], statuses: {} }) }));
vi.mock('../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTabSwitcher: null }) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

const ref = { kind: 'windowId', serverName: 'local', windowId: 7, pane: 1 } as const;
const win = (over: object = {}) => ({ id: 7, ownerType: 'project', serverName: 'local', tmuxTarget: 'main:1', windowType: 'terminal', ...over });
const muxRef = '{"kind":"tmux","workspace":"main","window":"w"}';
const listed = () => [{ name: 'main', windows: [{ index: 1, name: 'w', windowId: 7, ref: muxRef, panes: [{ index: 0, ordinal: 1, title: '', command: 'sh', active: true }] }] }];
const view = (props: Record<string, unknown> = {}, window: object = {}) => {
  const all = { serverName: 'local', target: 'w7', terminalRef: ref, project: { id: 1, name: 'P', windows: [win(window)] }, sessions: listed(), ...props } as any;
  globalThis.window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof globalThis.window.matchMedia;
  const element = (props: Record<string, unknown>) => <ToastProvider><HotkeyProvider><TerminalContainer {...(props as typeof all)} /></HotkeyProvider></ToastProvider>;
  const result = render(element(all));
  return { ...result, update: (more: Record<string, unknown>) => result.rerender(element({ ...all, ...more })) };
};
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const posted = () => mocks.api.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => [c[0], c[1].body && JSON.parse(c[1].body)]);
const missing = (props: Record<string, unknown> = {}, window: object = {}) => {
  const v = view(props, window);
  act(() => mocks.xterm.props.onWindowNotFound());
  return v;
};

beforeEach(() => { mocks.api.mockReset(); mocks.api.mockResolvedValue({}); mocks.xterm.props = {}; mocks.xterm.mounts = 0; localStorage.clear(); });

it('uses the registered window type to keep the supervised loading state on the server windows page', () => {
  view({ project: null, registeredWindow: win({ windowType: 'agent' }) });
  expect(mocks.xterm.props.supervised).toBe(true);
});

it('P0049: ウィンドウの場所が分かるまで「接続中…」を出し、分かるまで接続しない', () => {
  render(<ToastProvider><TerminalContainer serverName="unknown" target="main:1" /></ToastProvider>);
  // The toast's own live region is a status too, so the message is asked for and its role checked.
  expect(screen.getByText('terminal.connecting').closest('[role="status"]')).not.toBeNull();
  expect(screen.queryByTestId('xterm')).toBeNull();
});

it('P0050: 初回の接続に失敗したら 再接続 / ページを再読み込み / タブを閉じる を出す', async () => {
  const onCloseTab = vi.fn();
  view({ onCloseTab });
  act(() => mocks.xterm.props.onConnectTimeout());
  expect(screen.getByText('terminal.connectFailed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'terminal.reloadPage' })).toBeInTheDocument();
  await click('terminal.closeTab');
  expect(onCloseTab).toHaveBeenCalled();
  await click('terminal.reconnect');
  expect(mocks.xterm.mounts).toBe(2);
  expect(screen.queryByText('terminal.connectFailed')).toBeNull();
});

it('P0051: 再接続を使い切ったら「切断されました」と 再接続 / タブを閉じる を出す', async () => {
  const onCloseTab = vi.fn();
  view({ onCloseTab });
  act(() => mocks.xterm.props.onMaxRetriesReached());
  expect(screen.getByText('terminal.disconnected')).toBeInTheDocument();
  await click('terminal.closeTab');
  expect(onCloseTab).toHaveBeenCalled();
  await click('terminal.reconnect');
  expect(mocks.xterm.mounts).toBe(2);
  expect(screen.queryByText('terminal.disconnected')).toBeNull();
});

it('P0052: 眠っているウィンドウは「復帰」で respawn し、タブを閉じるもできる', async () => {
  const onCloseTab = vi.fn();
  view({ onCloseTab }, { sleeping: true });
  await click('terminal.closeTab');
  expect(onCloseTab).toHaveBeenCalled();
  await click('terminal.wake');
  expect(posted()).toEqual([['/windows/7/respawn', { force: false }]]);
});

it('P0053: 消えたウィンドウは「再起動」で respawn し、未登録の窓はその旨を出す', async () => {
  const onCloseTab = vi.fn();
  const first = missing({ onCloseTab });
  expect(screen.getByText('terminal.windowMissing')).toBeInTheDocument();
  await click('terminal.closeTab');
  expect(onCloseTab).toHaveBeenCalled();
  await click('terminal.respawn');
  expect(posted()).toEqual([['/windows/7/respawn', { force: false }]]);
  first.unmount();
  missing({ project: { id: 1, name: 'P', windows: [] } });
  expect(screen.getByText('terminal.unregisteredWindow')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'terminal.respawn' })).toBeNull();
});

it('P0054: 資源が足りないと警告を出し、「それでも再作成」で force を付けて送り直す', async () => {
  mocks.api.mockResolvedValueOnce({ error: 'insufficient_resources', resources: { ok: false, reasons: ['memory'], memAvailablePercent: 1, loadPerCore: 0, memAvailablePercentMin: 10, loadPerCoreMax: 2 } });
  missing();
  await click('terminal.respawn');
  await click('resourceWarning.respawnAnyway');
  expect(posted()).toEqual([['/windows/7/respawn', { force: false }], ['/windows/7/respawn', { force: true }]]);
});

it('P0057: 再作成で一部の分割を戻せなかったときは、理由をつけて知らせる', async () => {
  mocks.api.mockResolvedValueOnce({ tmuxTarget: 'main:1', notRestored: ['pane 2: no directory', 'pane 3: too small'] });
  missing();
  await click('terminal.respawn');
  expect(screen.getByText('terminal.respawnPartial: pane 2: no directory / pane 3: too small')).toBeInTheDocument();
});

it('P0055: 消えた表示は、後から窓の一覧に現れたら自動で戻して接続する', () => {
  const v = view({ sessions: [] });
  v.update({ sessions: [] });
  expect(screen.getByText('terminal.windowMissing')).toBeInTheDocument();
  expect(screen.queryByTestId('xterm')).toBeNull();
  v.update({ sessions: listed() });
  expect(screen.queryByText('terminal.windowMissing')).toBeNull();
  expect(screen.getByTestId('xterm')).toBeInTheDocument();
});

it.each([
  ['pane_stopped', 'terminal.paneUnavailable.stopped'],
  ['window_empty', 'terminal.paneUnavailable.emptyWindow'],
  ['pane_closed', 'terminal.paneUnavailable.closed'],
])('P0056: %s は画面中央の案内で知らせる', (reason, text) => {
  view();
  act(() => mocks.xterm.props.onPaneUnavailable(reason));
  expect(screen.getByText(text)).toBeInTheDocument();
});

it('P0057: 止まったペインの案内の「会話を再開」で respawn する', async () => {
  view({}, { ownerType: 'task', taskId: 3 });
  act(() => mocks.xterm.props.onPaneUnavailable('pane_stopped'));
  await click('terminal.paneUnavailable.resume');
  expect(posted()).toEqual([['/windows/7/respawn', { force: false }]]);
});

it('P0061: 閉じたペインの案内で「最初のペインを開く」「タブを閉じる」を選べる', async () => {
  const onRetargetPane = vi.fn();
  const onCloseTab = vi.fn();
  view({ terminalRef: { ...ref, pane: 2 }, onRetargetPane, onCloseTab });
  act(() => mocks.xterm.props.onPaneUnavailable('pane_closed'));
  await click('terminal.paneUnavailable.openFirstPane');
  expect(onRetargetPane).toHaveBeenCalledWith(1);
  act(() => mocks.xterm.props.onPaneUnavailable('pane_closed'));
  await click('terminal.paneUnavailable.closeTab');
  expect(onCloseTab).toHaveBeenCalled();
});
