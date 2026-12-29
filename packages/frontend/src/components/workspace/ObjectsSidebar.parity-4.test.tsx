import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import ObjectsSidebar from './ObjectsSidebar';

// The same list with and without conversations of v0.14.0 in the project (`mocks.chats`).
const mocks = vi.hoisted(() => ({ chats: [] as unknown[] }));
vi.mock('../../api/client', () => ({ api: vi.fn(async () => ({ ok: true })) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({
  windowIndicator: () => null, activityStatus: (_server: string, target: string) => (target === 'main:1' ? 'working' : 'idle'), findFinished: () => undefined, finishedEntries: [],
}) }));
vi.mock('../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => vi.fn() }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));

const chat = { id: 90, number: 1025, serverName: 'local', projectId: 1, cwd: '/tmp/x', title: '会話', owner: 'chat', windowId: null, activity: 'idle', problem: null, lastTurn: null, lastTurnId: null, schedules: [] as { id: string }[], updatedAt: '2026-01-01 00:00:00' };
const win = (id: number, label: string, over: object = {}) => ({ id, ownerType: 'project', serverName: 'local', tmuxTarget: `main:${id}`, windowType: 'terminal', label, labelSource: 'user', isPrimary: false, ...over });
const windows = [win(1, 'うごく'), win(2, 'まつ'), win(3, 'まつ別', { serverName: 'other' }), win(4, 'ねる', { sleeping: true }), win(5, 'きえた')];
const session = (ids: number[]) => [{ name: 'main', windows: ids.map((id) => ({ index: id, name: `w${id}`, windowId: id, ref: `{"kind":"tmux","workspace":"main","window":"w${id}"}`, panes: [{ index: 0, ordinal: 1, title: '', command: 'sh', active: true }] })) }];

function view(over: Record<string, unknown> = {}) {
  const props = {
    project: { id: 1, name: 'p', windows }, sessionData: { local: session([1, 2]), other: session([3]) }, activeTabId: null, mobile: false,
    projectServers: [{ serverName: 'local' }, { serverName: 'other' }], connectPane: vi.fn(), showWindowContextMenu: vi.fn(), onOpenAddWindow: vi.fn(), onOpenQuickAdd: vi.fn(),
    agentDefsLoading: false, agentDefsError: null, onCloseMobileSidebar: vi.fn(), tasks: [], browserGroups: {}, browserErrors: {}, refreshBrowserGroups: vi.fn(),
    browserGroupsLoaded: true, browserCapableServerNames: ['local'], tabs: [], closeTab: vi.fn(), openBrowser: vi.fn(), openTask: vi.fn(),
    showContextMenu: vi.fn(), showContextMenuAt: vi.fn(), onCapturePanes: vi.fn(), onStopOperation: vi.fn(), ...over,
  };
  render(<ObjectsSidebar {...props as any} />);
  return props;
}
const section = (name: RegExp) => screen.getByRole('button', { name });

beforeEach(async () => {
  localStorage.clear();
  mocks.chats = [];
  await i18n.changeLanguage('ja');
});

it.each([['チャットなし', []], ['チャットあり', [chat]]])('P0168 / P0169: ウィンドウを稼働中・待機・スリープ・オフラインに分け、開閉を前の版の記憶から引き継いで覚える（%s）', (_name, chats) => {
  mocks.chats = chats;
  // What v0.13.1 has stored: it knows nothing of the chats.
  localStorage.setItem('workspace-objects-collapsed-v2', JSON.stringify({ active: false, idle: true, sleeping: false, offline: true, browsers: false }));
  view();
  expect([/^稼働中/, /^待機中/, /^スリープ中/, /^オフライン/].map((name) => [section(name).textContent, section(name).getAttribute('aria-expanded')]))
    .toEqual([['稼働中1', 'true'], ['待機中2', 'false'], ['スリープ中1', 'true'], ['オフライン1', 'false']]);
  expect(screen.getByText('うごく')).toBeInTheDocument();
  expect(screen.queryByText('まつ')).toBeNull();
  fireEvent.click(section(/^待機中/));
  expect(screen.getByText('まつ')).toBeInTheDocument();
  // By server, in the order of the project's servers.
  expect(screen.getByText('まつ').compareDocumentPosition(screen.getByText('まつ別'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(JSON.parse(localStorage.getItem('workspace-objects-collapsed-v2')!)).toMatchObject({ idle: false, offline: true });
});

it('P0169: 初めはスリープとオフラインを畳む', () => {
  view();
  expect([/^稼働中/, /^待機中/, /^スリープ中/, /^オフライン/].map((name) => section(name).getAttribute('aria-expanded'))).toEqual(['true', 'true', 'false', 'false']);
});

it('P0170: 見出し横に件数を出し、「+」でウィンドウ追加を開く。読み込み中は「—」', () => {
  const v = view();
  expect(screen.getByText('オブジェクト')).toHaveTextContent('オブジェクト 5');
  fireEvent.click(screen.getByTitle('ウィンドウを追加'));
  expect(v.onOpenAddWindow).toHaveBeenCalled();
});

it('P0170: 読み込み中の件数は「—」', () => {
  view({ project: { id: 1, name: 'p', windows: [] }, browserGroupsLoaded: false });
  expect(screen.getByText('オブジェクト')).toHaveTextContent('オブジェクト —');
});

it('P0171: 検索欄で絞り込み、該当なしは検索語を出し、Esc で消す', () => {
  mocks.chats = [chat];
  view();
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: 'うごく' } });
  expect(screen.getByText('うごく')).toBeInTheDocument();
  expect(screen.queryByText('まつ')).toBeNull();
  expect(section(/^待機中/)).toHaveTextContent('待機中0');
  fireEvent.change(field, { target: { value: 'other' } });
  expect(screen.getByText('まつ別')).toBeInTheDocument();
  expect(screen.queryByText('うごく')).toBeNull();
  fireEvent.change(field, { target: { value: 'ないもの' } });
  expect(screen.getByText('「ないもの」に一致するオブジェクトはありません')).toBeInTheDocument();
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(field).toHaveValue('');
  expect(screen.getByText('うごく')).toBeInTheDocument();
});

it('予約のあるチャットの行にだけ「予約あり」を出す', () => {
  mocks.chats = [chat, { ...chat, id: 91, number: 1026, title: '予約つき', schedules: [{ id: 'a' }] }];
  view();
  expect(screen.getAllByText('予約あり')).toHaveLength(1);
  expect(screen.getByText('予約あり').closest('button')).toHaveTextContent('予約つき');
});

it('P0173: チャットは番号のどの書き方でも絞り込め、未題は「チャット W-番号」で出す', () => {
  mocks.chats = [chat, { ...chat, id: 91, number: 1026, title: null }];
  view();
  const field = screen.getByRole('textbox');
  for (const query of ['W-1025', 'w1025', '1025', 'Ｗ－１０２５']) {
    fireEvent.change(field, { target: { value: query } });
    expect(screen.getByText('会話')).toBeInTheDocument();
    expect(screen.queryByText('チャット W-1026')).toBeNull();
  }
  fireEvent.change(field, { target: { value: 'チャット W-1026' } });
  expect(screen.getByText('チャット W-1026')).toBeInTheDocument();
  expect(screen.queryByText('会話')).toBeNull();
});

it('P0172: 何も無いとき「ウィンドウを追加」と「ブラウザを開く」を出し、サーバーが複数なら選ばせる', () => {
  const v = view({ project: { id: 1, name: 'p', windows: [] }, browserCapableServerNames: ['local', 'other'] });
  expect(screen.getByText(/まだオブジェクトがありません/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'ウィンドウを追加' }).at(-1)!);
  expect(v.onOpenAddWindow).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '新しく開く' }));
  fireEvent.click(screen.getByText('other'));
  expect(v.openBrowser).toHaveBeenCalledWith('other', undefined);
});
