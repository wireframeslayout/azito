import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import type { AgentActivityPayload } from '../../types/notification';
import { AgentActivityProvider } from '../../hooks/useAgentActivity';
import HomeFeed from './HomeFeed';
import { MobileActiveWindowsPanel } from './MobileActiveWindowsPanel';
import { MobileStatusBar } from './MobileStatusBar';

// The rows come from the real activity state; a conversation of v0.14.0 can be among them (`mocks.chats`).
const mocks = vi.hoisted(() => ({ send: (_payload: unknown) => {}, chats: [] as unknown[], openTerminal: vi.fn(), openChat: vi.fn(), selectTaskTerminal: vi.fn(), servers: [] as unknown[] }));
vi.mock('../../api/client', () => ({ api: vi.fn(async () => []) }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: (h: { onAgentActivity: typeof mocks.send }) => { mocks.send = h.onAgentActivity; } }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ activeTabId: null, focusedTarget: null }) }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: mocks.openChat }) }));
vi.mock('../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => mocks.openTerminal }));
vi.mock('./TaskPanel', () => ({ selectTaskTerminal: mocks.selectTaskTerminal }));
vi.mock('../../hooks/useServerResources', async (importOriginal) => ({ ...await importOriginal<object>(), useServerResourcesContext: () => mocks.servers }));
vi.mock('./ServerHealthSheet', () => ({ ServerHealthSheet: ({ open }: { open: boolean }) => (open ? <div>health-sheet</div> : null) }));

const window = (n: number, over: Partial<AgentActivityPayload> = {}): AgentActivityPayload => ({
  serverName: 'local', target: `s:${n}`, windowId: n, projectId: 1, label: `窓${n}`, running: true, source: 'manual', operation: false, ...over,
});
const send = (payload: AgentActivityPayload) => act(() => mocks.send(payload));
const finish = (n: number, over: Partial<AgentActivityPayload> = {}) => send(window(n, { running: false, reason: 'completed', ...over }));
const chat = { id: 90, number: 90, serverName: 'local', projectId: 1, title: '会話', owner: 'chat', windowId: null, activity: 'running', problem: null, lastTurn: null, lastTurnId: 1 };
const titleData = { windowById: new Map(), taskById: new Map() };
const openTask = vi.fn();
const onClose = vi.fn();
const mount = async (view: React.ReactNode) => { await act(async () => { render(<AgentActivityProvider>{view}</AgentActivityProvider>); }); };
const measured = (memAvailablePercent: number) => ({ measurement: { memAvailablePercent, loadPerCore: 0.5 }, unavailable: null });
const button = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.chats = [];
  mocks.servers = [{ name: 'local', ...measured(80) }, { name: 'busy', ...measured(12) }];
  await i18n.changeLanguage('ja');
});

const task = (id: number, status: string, updatedAt: string, windows: unknown[] = []) => ({ id, title: `タスク${id}`, status, projectId: 1, updatedAt, windows });
const home = (allTasks: unknown[], onAddWindow = vi.fn()) => (
  <HomeFeed titleData={titleData} allTasks={allTasks as never} allProjects={[{ id: 1, name: '見本' }]} openTask={openTask} connectPane={vi.fn()} onAddWindow={onAddWindow} />
);

it('P0123: 「要対応」に回答待ち・承認待ちのタスクを新しい順に並べ、押すと開く。0 件なら欄を出さない', async () => {
  await mount(home([task(1, 'waiting_input', '2026-01-01T00:00:00Z'), task(2, 'pending_approval', '2026-01-02T00:00:00Z'), task(3, 'open', '2026-01-03T00:00:00Z')]));
  expect(screen.getByText('要対応')).toBeInTheDocument();
  expect(screen.getAllByText(/^タスク\d/).map((e) => e.textContent)).toEqual(['タスク2', 'タスク1']);
  fireEvent.click(screen.getByText('タスク1'));
  expect(openTask).toHaveBeenCalledWith(1, 'タスク1', 1);
});

it('P0124: 「稼働中」に動いている窓をタスクごとにまとめ、承認待ちと本数を示し、押すと開く', async () => {
  mocks.chats = [chat];
  await mount(home([task(3, 'in_progress', '2026-01-01T00:00:00Z', [{}, {}, {}])]));
  expect(screen.queryByText('要対応')).toBeNull();
  send(window(1, { taskId: 3 }));
  send(window(2, { taskId: 3, status: 'blocked' }));
  send(window(4));
  const grouped = screen.getByText(/3ウィンドウ中 2稼働/).closest('button')!;
  expect(grouped).toHaveTextContent('承認待ち');
  fireEvent.click(grouped);
  expect(openTask).toHaveBeenCalledWith(3, expect.any(String), 1);
  fireEvent.click(screen.getByText(/1ウィンドウ中 1稼働/).closest('button')!);
  expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:4', windowId: 4 }, 1);
  expect(mocks.openChat).not.toHaveBeenCalled();
});

it('P0125: 稼働中が無いとき「いません」と「ウィンドウを追加」を出す', async () => {
  const onAddWindow = vi.fn();
  await mount(home([], onAddWindow));
  expect(screen.getByText('稼働中のエージェントはいません')).toBeInTheDocument();
  fireEvent.click(button('ウィンドウを追加'));
  expect(onAddWindow).toHaveBeenCalled();
});

const panel = () => <MobileActiveWindowsPanel titleData={titleData} onClose={onClose} connectPane={vi.fn()} openTask={openTask} taskWindows={[]} />;

it('P0160: スマホの吹き出しは作業中・承認待ち・完了を一覧し、押すと開いて閉じる。空は「ありません」', async () => {
  await mount(panel());
  expect(screen.getByText('稼働中のウィンドウはありません')).toBeInTheDocument();
  mocks.chats = [chat];
  send(window(1, { taskId: 3 }));
  send(window(2, { status: 'blocked' }));
  finish(4);
  expect(button(/窓1/).querySelector('.aw-braille-spinner')).not.toBeNull();
  expect(button(/窓2/)).toHaveTextContent('承認待ち');
  expect(button(/窓4/)).toHaveTextContent('完了 · 今');
  fireEvent.click(button(/窓1/));
  expect(openTask).toHaveBeenCalledWith(3, 'Task #3', 1);
  fireEvent.click(button(/窓2/));
  expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:2', windowId: 2 }, 1);
  expect(onClose).toHaveBeenCalledTimes(2);
});

it('P0161: 吹き出しの履歴を開閉し、1 件ずつ・まとめて消す。押せる場所は 44px 以上', async () => {
  await mount(panel());
  for (const n of [1, 2, 3]) finish(n);
  for (const n of [1, 2, 3]) fireEvent.click(button(new RegExp(`窓${n}`)));
  expect(screen.queryByText(/^窓1/)).toBeNull();
  fireEvent.click(button('確認済み 3 / 10'));
  const remove = screen.getAllByRole('button', { name: '履歴から削除' });
  expect(remove).toHaveLength(3);
  for (const target of [remove[0], button('履歴を消去')]) expect([target.style.minWidth, target.style.minHeight]).toEqual(['44px', '44px']);
  fireEvent.click(remove[0]);
  expect(screen.getAllByRole('button', { name: '履歴から削除' })).toHaveLength(2);
  fireEvent.click(button('履歴を消去'));
  expect(screen.getByText('稼働中のウィンドウはありません')).toBeInTheDocument();
});

const bar = (allTasks: unknown[] = []) => <MobileStatusBar titleData={titleData} allTasks={allTasks as never} openTask={openTask} connectPane={vi.fn()} />;
const strip = () => screen.getByRole('button', { name: '稼働ステータス' });

it('P0162: 下の帯に稼働中の数・未確認の完了の数・一番悪いサーバーの MEM を出し、作業中は光が流れる', async () => {
  await mount(bar());
  expect(strip()).toHaveTextContent('0 稼働中');
  expect(strip()).toHaveTextContent('MEM 88%');
  expect(strip().querySelector('.aw-sweep-overlay')).toBeNull();
  send(window(1));
  finish(2);
  expect(strip()).toHaveTextContent('1 稼働中·✓1');
  expect(strip().querySelector('.aw-sweep-overlay')).not.toBeNull();
});

it('P0163: 帯で一覧を開き、もう一度か外側で閉じる。閉じると未確認の完了が既読になる', async () => {
  await mount(bar());
  finish(1);
  fireEvent.click(strip());
  expect(screen.getByRole('dialog').style.maxHeight).toBe('60vh');
  expect(screen.getByText('最近完了 1')).toBeInTheDocument();
  fireEvent.click(strip());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(strip()).not.toHaveTextContent('✓');
  finish(2);
  fireEvent.click(strip());
  fireEvent.pointerDown(document.body);
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(strip()).not.toHaveTextContent('✓');
});

it('P0164: 一覧は作業中の窓をタスク単位でまとめ、承認待ちは点を変え、押すと開く', async () => {
  mocks.chats = [chat];
  await mount(bar([task(3, 'in_progress', '2026-01-01T00:00:00Z')]));
  send(window(1, { taskId: 3 }));
  send(window(2, { taskId: 3, status: 'blocked' }));
  send(window(4));
  fireEvent.click(strip());
  expect(screen.getByText('稼働中 3')).toBeInTheDocument();
  const grouped = button(/窓2/);
  expect(grouped.querySelector('.aw-blocked-dot')).not.toBeNull();
  expect(button(/窓4/).querySelector('.aw-braille-spinner')).not.toBeNull();
  fireEvent.click(button(/窓4/));
  expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:4', windowId: 4 }, 1);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(strip());
  fireEvent.click(button(/窓2/));
  expect(openTask).toHaveBeenCalledWith(3, expect.stringContaining('窓2'), 1);
});

it('P0165: 一覧に未確認の完了と、開閉できる上限つきの履歴を出し、開く・1 件消す・全部消す', async () => {
  await mount(bar());
  finish(1);
  finish(2);
  fireEvent.click(strip());
  fireEvent.click(button(/窓1/));
  expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:1', windowId: 1 }, 1);
  finish(3);
  fireEvent.click(strip());
  expect(screen.getByText('最近完了 1')).toBeInTheDocument();
  expect(screen.queryByText(/^窓1/)).toBeNull();
  fireEvent.click(button('確認済み 2 / 10'));
  fireEvent.click(screen.getAllByRole('button', { name: '履歴から削除' })[0]);
  expect(button('確認済み 1 / 10')).toBeInTheDocument();
  fireEvent.click(button('履歴を消去'));
  expect(screen.queryByText(/確認済み/)).toBeNull();
  expect(screen.getByText(/^窓3/)).toBeInTheDocument();
});

it('P0166: 一覧にサーバーの健康（理由と MEM・CPU）を出し、「詳細」で健康シートを開く。中身が無いと「ありません」', async () => {
  await mount(bar());
  fireEvent.click(strip());
  expect(screen.getByText('稼働中のエージェントはありません')).toBeInTheDocument();
  expect(screen.getByRole('dialog')).toHaveTextContent('サーバーヘルス');
  expect(screen.getByText('MEM').parentElement).toHaveTextContent('88%');
  expect(screen.getByText('CPU').parentElement).toHaveTextContent('50%');
  fireEvent.click(button(/詳細を表示/));
  expect(screen.getByText('health-sheet')).toBeInTheDocument();
  expect(screen.queryByText('MEM')).toBeNull();
});
