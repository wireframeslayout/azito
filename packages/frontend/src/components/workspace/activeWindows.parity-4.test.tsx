import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import type { AgentActivityPayload } from '../../types/notification';
import { AgentActivityProvider } from '../../hooks/useAgentActivity';
import ActiveWindowIcons from './ActiveWindowIcons';
import ActiveWindowsSection from './ActiveWindowsSection';

// The rows come from the real activity state; a conversation of v0.14.0 can be among them (`mocks.chats`).
const mocks = vi.hoisted(() => ({ send: (_payload: unknown) => {}, chats: [] as unknown[], openTerminal: vi.fn(), openChat: vi.fn(), selectTaskTerminal: vi.fn() }));
vi.mock('../../api/client', () => ({ api: vi.fn(async () => []) }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: (h: { onAgentActivity: typeof mocks.send }) => { mocks.send = h.onAgentActivity; } }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ activeTabId: null, focusedTarget: null }) }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: mocks.openChat }) }));
vi.mock('../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => mocks.openTerminal }));
vi.mock('./TaskPanel', () => ({ selectTaskTerminal: mocks.selectTaskTerminal }));

const window = (n: number, over: Partial<AgentActivityPayload> = {}): AgentActivityPayload => ({
  serverName: 'local', target: `s:${n}`, windowId: n, projectId: 1, label: `窓${n}`, running: true, source: 'manual', operation: false, ...over,
});
const send = (payload: AgentActivityPayload) => act(() => mocks.send(payload));
const finish = (n: number, over: Partial<AgentActivityPayload> = {}) => send(window(n, { running: false, reason: 'completed', ...over }));
const chat = { id: 90, number: 90, serverName: 'local', projectId: 1, title: '会話', owner: 'chat', windowId: null, activity: 'running', problem: null, lastTurn: null, lastTurnId: 1 };
const titleData = { windowById: new Map(), taskById: new Map() };
const openTask = vi.fn();
const props = { titleData, connectPane: vi.fn(), openTask, taskWindows: [] };
const mount = async (view: React.ReactNode) => { await act(async () => { render(<AgentActivityProvider>{view}</AgentActivityProvider>); }); };

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.chats = [];
  await i18n.changeLanguage('ja');
});

it('P0104: 細いサイドバーは注意の要る窓だけをアイコンで縦に並べ、作業中は回転、完了は緑の印、下にタスク番号を出す', async () => {
  await mount(<ActiveWindowIcons {...props} />);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  send(window(1, { taskId: 3 }));
  finish(2);
  const working = screen.getByTitle('窓1 · W-1');
  expect(working.querySelector('.aw-braille-spinner')).not.toBeNull();
  expect(working.parentElement).toHaveTextContent('#3');
  const done = screen.getByTitle('窓2 · W-2');
  expect(done.querySelector('.aw-braille-spinner')).toBeNull();
  expect(done).toHaveTextContent('✳');
  expect(done.querySelectorAll('span').length).toBeGreaterThan(1);
});

it('P0105: アイコンを押すとその窓（タスクならタスクの端末）を開き、完了のものは見たことになる', async () => {
  mocks.chats = [chat];
  await mount(<ActiveWindowIcons {...props} />);
  send(window(1, { taskId: 3 }));
  finish(2);
  fireEvent.click(screen.getByTitle('窓1 · W-1'));
  expect(mocks.selectTaskTerminal).toHaveBeenCalledWith(3, { serverName: 'local', target: 's:1' });
  expect(openTask).toHaveBeenCalledWith(3, 'Task #3', 1);
  expect(mocks.openTerminal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTitle('窓2 · W-2'));
  expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:2', windowId: 2 }, 1);
  expect(screen.queryByTitle('窓2 · W-2')).toBeNull();
  expect(screen.getByTitle('窓1 · W-1')).toBeInTheDocument();
  expect(mocks.openChat).not.toHaveBeenCalled();
});

it('P0106: 入り切らない分は「+N」で一覧を開いてそこから開き、Esc か外側のクリックで閉じる', async () => {
  await mount(<ActiveWindowIcons {...props} />);
  for (const n of [1, 2, 3, 4, 5, 6]) send(window(n));
  fireEvent.click(screen.getByText('+2'));
  expect(within(screen.getByRole('menu')).getAllByRole('menuitem')).toHaveLength(2);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(screen.getByText('+2'));
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(screen.getByText('+2'));
  fireEvent.click(screen.getByRole('menuitem', { name: /^.?窓6/ }));
  expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:6', windowId: 6 }, 1);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('P0107: チャットの行は題名に W-番号を添え、開くときは W-番号を題名に混ぜない', async () => {
  mocks.chats = [chat];
  await mount(<ActiveWindowsSection {...props} />);
  fireEvent.click(screen.getByTitle('会話 · W-90'));
  expect(mocks.openChat).toHaveBeenCalledWith(1, 90, '会話');
});

it('P0107: 題名の無いチャットは「チャット W-番号」で出し、開くときは題名無しで開く', async () => {
  mocks.chats = [{ ...chat, title: null }];
  await mount(<ActiveWindowsSection {...props} />);
  fireEvent.click(screen.getByTitle('チャット W-90'));
  expect(mocks.openChat).toHaveBeenCalledWith(1, 90, null);
});

it('P0107: 見出しで欄を開閉して状態を覚え、0 件は押せず、0 件から増えると自動で開く', async () => {
  localStorage.setItem('active-windows-collapsed', '1');
  await mount(<ActiveWindowsSection {...props} />);
  const header = () => screen.getByRole('button', { name: /^アクティブウィンドウ/ });
  expect(header()).toBeDisabled();
  expect(header()).toHaveTextContent('アクティブウィンドウ (0)');
  send(window(1));
  expect(header()).toHaveTextContent('アクティブウィンドウ (1)');
  expect(header()).toHaveAttribute('aria-expanded', 'true');
  expect(header().parentElement!.style.maxHeight).toBe('50%');
  expect(localStorage.getItem('active-windows-collapsed')).toBe('0');
  fireEvent.click(header());
  expect(header()).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('窓1 · W-1')).toBeNull();
  expect(localStorage.getItem('active-windows-collapsed')).toBe('1');
});

it('P0108 / P0238: 承認待ち・作業中・完了を状態つきで順に並べ、行を押すと開く', async () => {
  await mount(<ActiveWindowsSection {...props} />);
  finish(1);
  send(window(2, { taskId: 3 }));
  send(window(3, { status: 'blocked' }));
  const rows = [...document.querySelectorAll('.aw-history-row')];
  expect(rows.map((row) => /窓\d/.exec(row.textContent!)![0])).toEqual(['窓3', '窓2', '窓1']);
  expect(rows[0].querySelector('.aw-blocked-dot')).not.toBeNull();
  expect(rows[0]).toHaveTextContent('承認待ち');
  expect(rows[1].querySelector('.aw-braille-spinner')).not.toBeNull();
  expect(rows[1]).toHaveTextContent('#3');
  expect(rows[2].querySelector('circle')).not.toBeNull();
  expect(rows[2]).toHaveTextContent('完了 · 今');
  fireEvent.click(screen.getByTitle('窓2 · W-2'));
  expect(openTask).toHaveBeenCalledWith(3, 'Task #3', 1);
  fireEvent.click(screen.getByTitle('窓3 · W-3 (承認待ち)'));
  expect(mocks.openTerminal).toHaveBeenLastCalledWith({ serverName: 'local', target: 's:3', windowId: 3 }, 1);
});

it('P0109 / P0239: 完了して見た窓は件数（上限つき）の付いた履歴に分かれて薄く残り、見出しの件数からは外れる', async () => {
  mocks.chats = [chat];
  await mount(<ActiveWindowsSection {...props} />);
  finish(1);
  finish(2);
  expect(screen.getByText('アクティブウィンドウ (3)')).toBeInTheDocument();
  fireEvent.click(screen.getByTitle('窓1 · W-1 (完了)'));
  expect(screen.getByText('アクティブウィンドウ (2)')).toBeInTheDocument();
  expect(screen.getByText('確認済み 1 / 10')).toBeInTheDocument();
  expect(screen.getByTitle('窓1 · W-1 (完了)').style.color).toBe('var(--text-dim)');
  expect(screen.getByTitle('窓2 · W-2 (完了)').style.color).toBe('var(--text)');
});

it('P0110 / P0111: 履歴は 1 件だけ × で消すか、ゴミ箱でまとめて消す', async () => {
  await mount(<ActiveWindowsSection {...props} />);
  for (const n of [1, 2, 3, 4]) finish(n);
  for (const n of [1, 2, 3]) fireEvent.click(screen.getByTitle(`窓${n} · W-${n} (完了)`));
  const row = screen.getByTitle('窓2 · W-2 (完了)').closest<HTMLElement>('.aw-history-row')!;
  fireEvent.click(within(row).getByRole('button', { name: '履歴から削除' }));
  expect(screen.queryByTitle('窓2 · W-2 (完了)')).toBeNull();
  expect(screen.getByText('確認済み 2 / 10')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '履歴を消去' }));
  expect(screen.queryByText(/確認済み/)).toBeNull();
  expect([...document.querySelectorAll('.aw-history-row')].map((r) => /窓\d/.exec(r.textContent!)![0])).toEqual(['窓4']);
});
