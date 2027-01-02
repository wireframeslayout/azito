import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { ConversationDirectoryContext, type ConversationDirectory } from '../../../hooks/useConversationDirectory';
import i18n from '../../../i18n';
import type { ConversationMessage, MessagesOverview } from './types';
import { useMessagingView } from './useMessagingView';
import type { RestartControl } from './MessagingDialog';

const mocks = vi.hoisted(() => ({
  mobile: false, readOnly: false, overview: vi.fn(), thread: vi.fn(), put: vi.fn(), toast: vi.fn(),
}));
vi.mock('../../../api/contractClient', () => ({
  callApiWithStatus: (key: string, input: { query?: { number: string; since?: string; with?: string }; body?: unknown }, init?: { signal?: AbortSignal }) => {
    if (key === 'GET /api/messages/overview') return mocks.overview(input.query!.number, input.query!.since, init?.signal);
    return key === 'GET /api/messages' ? mocks.thread(input.query!.number, input.query!.with, init?.signal) : mocks.put(key, input);
  },
}));
vi.mock('../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [{ type: 'codex', label: 'Codex' }] }) }));

const t = (key: string, values?: Record<string, unknown>) => i18n.t(`chat:messaging.${key}`, values) as string;

const peer = (over: Partial<MessagesOverview['peers'][number]> = {}): MessagesOverview['peers'][number] => ({
  number: 'W-52', name: 'API', harness: 'codex', exists: true, count: 4,
  last: { id: 'm1', direction: 'out', excerpt: 'fixed', state: 'notified', reason: 'unread_in_terminal', createdAt: '2026-01-16 02:10:05' },
  ...over,
});
const overview = (over: Partial<MessagesOverview> = {}): MessagesOverview => ({
  number: 'W-41', available: true, enabled: false, wakes: true, harness: 'claude', asksPermission: true, countSince: 0, peers: [], ...over,
});
const answers = (body: MessagesOverview) => mocks.overview.mockResolvedValue({ status: 200, body });
const putAnswers = (restartNeeded: boolean) => mocks.put.mockResolvedValue({ status: 200, body: { number: 'W-41', enabled: true, restartNeeded } });

const directory = { entries: [], loaded: true, find: (n: number) => (n === 52 ? { number: 52 } : null), open: vi.fn(), lookFor: vi.fn(), readTitles: () => () => {} } as unknown as ConversationDirectory;

interface HostProps { number: string | null; signal?: string; restart?: RestartControl }
function Host({ number, signal = 'a', restart }: HostProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const view = useMessagingView({ number, changeSignal: signal, restart, menuRef });
  return (
    <>
      <div ref={menuRef}><button type="button">heading menu</button></div>
      {view.panel?.render()}
      {view.menuItem && (
        <button type="button" role="menuitemcheckbox" aria-checked={view.menuItem.selected} disabled={view.menuItem.disabled} onClick={view.menuItem.onClick}>menu</button>
      )}
      {view.dialog}
    </>
  );
}
const element = (props: HostProps) => (
  <HotkeyProvider><ConversationDirectoryContext.Provider value={directory}><Host {...props} /></ConversationDirectoryContext.Provider></HotkeyProvider>
);
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function show(props: Partial<HostProps> = {}) {
  const view = render(element({ number: 'W-41', ...props }));
  await pass();
  return { update: async (next: Partial<HostProps>) => { view.rerender(element({ number: 'W-41', ...props, ...next })); await pass(); } };
}
const click = async (node: HTMLElement) => { await act(async () => { node.focus(); fireEvent.click(node); }); await pass(); };
const menu = () => screen.queryByRole('menuitemcheckbox');
const countButton = () => document.querySelector<HTMLButtonElement>('.messages-button');
const turnOnButton = () => screen.getByRole('button', { name: t('confirm.turnOn') });
const toggle = () => screen.getByRole('checkbox', { name: t('toggle') });

beforeEach(async () => {
  await i18n.changeLanguage('ja');
  vi.useFakeTimers();
  mocks.mobile = false;
  mocks.readOnly = false;
  mocks.overview.mockReset();
  mocks.thread.mockReset().mockResolvedValue({ status: 200, body: [] });
  mocks.put.mockReset();
  mocks.toast.mockReset();
  answers(overview());
});
afterEach(() => vi.useRealTimers());

describe('what is offered', () => {
  it('asks nothing on a read-only device', async () => {
    mocks.readOnly = true;
    await show();
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
  });

  it.each([
    ['a hub without the overview', { status: 404, body: { error: 'Not Found' } }],
    ['a conversation messaging is not available in', { status: 200, body: overview({ available: false }) }],
  ])('offers nothing for %s', async (_, answer) => {
    mocks.overview.mockResolvedValue(answer);
    await show();
    expect(menu()).toBeNull();
    expect(countButton()).toBeNull();
  });

  it('shows no count button with messaging off and nothing written, and reads no more while the list is closed', async () => {
    await show();
    await pass(30_000);
    expect(countButton()).toBeNull();
    expect(mocks.overview).toHaveBeenCalledTimes(1);
  });

  it('adds up the counts of the others', async () => {
    answers(overview({ peers: [peer(), peer({ number: 'W-30', count: 1 })] }));
    await show();
    expect(countButton()).toHaveAccessibleName(t('button', { count: 5 }));
  });
});

describe('turning on and off', () => {
  it('asks first, sends once however often it is pressed, and closes', async () => {
    let release!: (value: unknown) => void;
    mocks.put.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    await show();
    await click(menu()!);
    expect(screen.getByRole('dialog')).toHaveTextContent(t('confirm.usage'));
    await click(turnOnButton());
    fireEvent.click(screen.getByRole('dialog').querySelector<HTMLButtonElement>('.btn-primary')!);
    expect(mocks.put).toHaveBeenCalledTimes(1);
    expect(menu()).toBeDisabled();
    answers(overview({ enabled: true }));
    await act(async () => release({ status: 200, body: { restartNeeded: false } }));
    await pass();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(menu()).toBeChecked();
    expect(countButton()).not.toBeNull();
  });

  it('keeps the text it was opened with', async () => {
    await show();
    await click(menu()!);
    answers(overview({ wakes: false }));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await pass();
    expect(screen.getByRole('dialog')).toHaveTextContent(t('confirm.usage'));
  });

  it('stays open with the reason when turning on fails', async () => {
    mocks.put.mockResolvedValue({ status: 409, body: { error: 'refused here' } });
    await show();
    await click(menu()!);
    await click(turnOnButton());
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('refused here');
    expect(menu()).not.toBeChecked();
  });

  it('cannot be turned on from the menu before the conversation was read', async () => {
    mocks.overview.mockResolvedValue({ status: 500, body: { error: 'boom' } });
    await show();
    expect(menu()).toBeDisabled();
  });

  it('turns off at once, and puts the switch back with the reason when that fails', async () => {
    answers(overview({ enabled: true }));
    mocks.put.mockResolvedValue({ status: 500, body: { error: 'no' } });
    await show();
    await click(countButton()!);
    await click(toggle());
    expect(screen.queryByText(t('confirm.peers'))).toBeNull();
    expect(toggle()).toBeChecked();
    expect(screen.getByRole('alert')).toHaveTextContent(t('offFailed', { error: 'no' }));
  });

  it('says a failure from the menu in a toast', async () => {
    answers(overview({ enabled: true }));
    mocks.put.mockRejectedValue(new Error('offline'));
    await show();
    await click(menu()!);
    expect(mocks.toast).toHaveBeenCalledWith(t('offFailed', { error: 'offline' }), { error: true });
  });

  it('closes the panel before asking, from its switch', async () => {
    answers(overview({ peers: [peer()] }));
    await show();
    await click(countButton()!);
    await click(toggle());
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toHaveTextContent(t('confirm.peers'));
  });
});

describe('the confirmation is made from a read of its own', () => {
  const retryButton = () => screen.getByRole('button', { name: i18n.t('chat:retry') as string });

  it('cannot be confirmed until that read answers, and words what it answered', async () => {
    await show();
    let release!: (value: unknown) => void;
    mocks.overview.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    await click(menu()!);
    expect(turnOnButton()).toBeDisabled();
    expect(screen.getByRole('dialog')).not.toHaveTextContent(t('confirm.usage'));
    await act(async () => release({ status: 200, body: overview({ asksPermission: false }) }));
    await pass();
    expect(turnOnButton()).toBeEnabled();
    expect(screen.getByRole('dialog')).toHaveTextContent(t('confirm.unattended'));
  });

  it('says why it could not be read, and reads again when asked', async () => {
    await show();
    mocks.overview.mockResolvedValue({ status: 500, body: { error: 'ledger down' } });
    await click(menu()!);
    expect(turnOnButton()).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('ledger down');
    answers(overview());
    await click(retryButton());
    expect(turnOnButton()).toBeEnabled();
  });

  it('closes when the read shows messaging already on', async () => {
    await show();
    answers(overview({ enabled: true }));
    await click(menu()!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(menu()).toBeChecked();
    expect(mocks.put).not.toHaveBeenCalled();
  });
});

describe('what was written is shown without the next read', () => {
  it.each([[false, true], [true, false]])('from %s to %s, though that read fails', async (before, after) => {
    answers(overview({ enabled: before, peers: [peer()] }));
    mocks.put.mockImplementation(async () => {
      mocks.overview.mockRejectedValue(new Error('offline'));
      return { status: 200, body: { number: 'W-41', enabled: after, restartNeeded: false } };
    });
    await show();
    await click(countButton()!);
    if (before) await click(toggle());
    else {
      mocks.overview.mockResolvedValueOnce({ status: 200, body: overview({ peers: [peer()] }) });
      await click(toggle());
      await click(turnOnButton());
    }
    expect((menu() as HTMLElement).getAttribute('aria-checked')).toBe(String(after));
  });

  it('is not undone by a read asked before it', async () => {
    answers(overview({ enabled: true, peers: [peer()] }));
    const view = await show();
    let release!: (value: unknown) => void;
    mocks.overview.mockReturnValueOnce(new Promise((resolve) => { release = resolve; })).mockRejectedValue(new Error('offline'));
    await view.update({ signal: 'b' });
    await pass(10_000);
    mocks.put.mockResolvedValue({ status: 200, body: { number: 'W-41', enabled: false, restartNeeded: false } });
    await click(menu()!);
    await act(async () => release({ status: 200, body: overview({ enabled: true }) }));
    await pass();
    expect(menu()).not.toBeChecked();
  });
});

describe('answers slower than the interval', () => {
  const after = (ms: number, value: unknown) => () => new Promise((resolve) => { setTimeout(() => resolve(value), ms); });

  it('shows the exchange, with one request at a time', async () => {
    answers(overview({ peers: [peer()] }));
    mocks.thread.mockImplementation(after(25_000, { status: 200, body: [] }));
    await show();
    await click(countButton()!);
    await click(document.querySelector<HTMLButtonElement>('[data-peer="W-52"]')!);
    await pass(24_000);
    expect(mocks.thread).toHaveBeenCalledTimes(1);
    await pass(2_000);
    expect(screen.getByText(t('empty'))).toBeInTheDocument();
    expect(mocks.thread).toHaveBeenCalledTimes(2);
  });

  it('shows the count', async () => {
    mocks.overview.mockImplementation(after(25_000, { status: 200, body: overview({ peers: [peer()] }) }));
    const view = await show();
    await view.update({ signal: 'b' });
    await pass(20_000);
    expect(mocks.overview).toHaveBeenCalledTimes(1);
    await pass(6_000);
    expect(countButton()).not.toBeNull();
  });
});

describe('a request that is never answered', () => {
  /** As `fetch` does: rejects when the request is given up, and not otherwise. */
  const never = (_number: string, _other: string, signal?: AbortSignal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
  const retryButton = () => screen.getByRole('button', { name: i18n.t('chat:retry') as string });

  it('fails the confirmation after 30 seconds, with a way to read again', async () => {
    await show();
    mocks.overview.mockImplementation(never);
    await click(menu()!);
    await pass(29_000);
    expect(screen.queryByRole('alert')).toBeNull();
    await pass(1_000);
    expect(screen.getByRole('alert')).toHaveTextContent(t('timeout'));
    answers(overview());
    await click(retryButton());
    expect(turnOnButton()).toBeEnabled();
  });

  it('fails the exchange after 30 seconds, with a way to read again', async () => {
    answers(overview({ peers: [peer()] }));
    mocks.thread.mockImplementation(never);
    await show();
    await click(countButton()!);
    await click(document.querySelector<HTMLButtonElement>('[data-peer="W-52"]')!);
    await pass(30_000);
    expect(screen.getByText(t('loadFailed'))).toBeInTheDocument();
    expect(retryButton()).toBeInTheDocument();
  });
});

describe('a write for the conversation that was left', () => {
  it('does not drop the read of the one shown now', async () => {
    answers(overview({ enabled: true }));
    let written!: (value: unknown) => void;
    mocks.put.mockReturnValue(new Promise((resolve) => { written = resolve; }));
    const view = await show();
    await click(menu()!);
    let answered!: (value: unknown) => void;
    mocks.overview.mockReturnValue(new Promise((resolve) => { answered = resolve; }));
    await view.update({ number: 'W-42' });
    await act(async () => written({ status: 200, body: { number: 'W-41', enabled: false, restartNeeded: false } }));
    await act(async () => answered({ status: 200, body: overview({ number: 'W-42', peers: [peer()] }) }));
    await pass();
    expect(countButton()).not.toBeNull();
  });
});

describe('a read waiting behind another one', () => {
  /** The first request answers after 25 seconds, so that the ticks in between are waiting behind it. */
  const slowly = (body: unknown) => () => new Promise((resolve) => { setTimeout(() => resolve({ status: 200, body }), 25_000); });
  const hide = () => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  afterEach(() => vi.restoreAllMocks());

  async function openList() {
    answers(overview({ peers: [peer()] }));
    await show();
    mocks.overview.mockClear().mockImplementation(slowly(overview({ peers: [peer()] })));
    await click(countButton()!);
    await pass(12_000);
  }

  it('does not start once the list is closed', async () => {
    await openList();
    await click(countButton()!);
    await pass(30_000);
    expect(mocks.overview).toHaveBeenCalledTimes(1);
  });

  it('does not start once the page is hidden', async () => {
    await openList();
    hide();
    await pass(30_000);
    expect(mocks.overview).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the exchange is left', async () => { await click(screen.getByRole('button', { name: t('back') })); }],
    ['the page is hidden', async () => { hide(); }],
  ])('of an exchange does not start once %s', async (_, leave) => {
    answers(overview({ peers: [peer()] }));
    mocks.thread.mockImplementation(slowly([]));
    await show();
    await click(countButton()!);
    await click(document.querySelector<HTMLButtonElement>('[data-peer="W-52"]')!);
    await pass(12_000);
    await leave();
    await pass(30_000);
    expect(mocks.thread).toHaveBeenCalledTimes(1);
  });
});

describe('a first read that fails', () => {
  it('is made again every 10 seconds, but not while the page is hidden', async () => {
    mocks.overview.mockRejectedValue(new Error('offline'));
    await show();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await pass(30_000);
    expect(mocks.overview).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    answers(overview({ peers: [peer()] }));
    await pass(10_000);
    expect(countButton()).not.toBeNull();
    visibility.mockRestore();
    await pass(30_000);
    expect(mocks.overview).toHaveBeenCalledTimes(2);
  });
});

describe('where the focus goes when the count button is gone', () => {
  const headingMenu = () => screen.getByRole('button', { name: 'heading menu' });
  async function turnOffWithNothingCounted() {
    answers(overview({ enabled: true }));
    mocks.put.mockImplementation(async () => {
      answers(overview());
      return { status: 200, body: { number: 'W-41', enabled: false, restartNeeded: false } };
    });
    await show();
    await click(countButton()!);
    await click(toggle());
  }

  it('is the heading menu after the list is closed', async () => {
    await turnOffWithNothingCounted();
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
    // The key is acted on a task later, and the focus is moved a task after what it closed is gone.
    await pass(10);
    await pass(10);
    expect(countButton()).toBeNull();
    expect(headingMenu()).toHaveFocus();
  });

  it('is the heading menu after a confirmation asked from the list is cancelled', async () => {
    await turnOffWithNothingCounted();
    await click(toggle());
    await click(screen.getByRole('button', { name: i18n.t('common:actions.cancel') as string }));
    await pass(10);
    expect(countButton()).toBeNull();
    expect(headingMenu()).toHaveFocus();
  });
});

describe('when the CLI has to be started again', () => {
  const restart = (over: Partial<RestartControl> = {}): RestartControl => ({ respawn: vi.fn(), respawning: false, error: null, ...over });
  async function turnOn(props: Partial<HostProps>) {
    putAnswers(true);
    const view = await show(props);
    await click(menu()!);
    await click(turnOnButton());
    return view;
  }

  it('starts a terminal window again after saying that work stops, and closes when done', async () => {
    const respawn = vi.fn((done: () => void) => done());
    await turnOn({ restart: restart({ respawn }) });
    expect(screen.getByRole('dialog')).toHaveTextContent(t('restart.stops'));
    await click(screen.getByRole('button', { name: t('restart.run') }));
    expect(respawn).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows why the window could not be started again', async () => {
    const view = await turnOn({ restart: restart() });
    await click(screen.getByRole('button', { name: t('restart.run') }));
    await view.update({ restart: restart({ error: 'window gone' }) });
    expect(screen.getByRole('alert')).toHaveTextContent('window gone');
  });

  it.each([
    ['a chat', undefined, 'W-41'],
    ['the CLI window of a chat (read as another number)', restart(), 'W-90'],
  ])('only says so for %s', async (_, control, number) => {
    await turnOn({ number, restart: control });
    expect(screen.getByRole('dialog')).toHaveTextContent(t('restart.cli'));
    expect(screen.queryByRole('button', { name: t('restart.run') })).toBeNull();
  });
});

describe('the list and the exchange', () => {
  const message = (n: number): ConversationMessage => ({
    id: `m${n}`, threadId: `m${n}`, replyTo: null, from: { number: 'W-41', name: 'me' }, to: { number: 'W-52', name: 'API' },
    direction: 'out', text: `text ${n}`, state: 'read', reason: null, createdAt: '2026-01-16 02:10:05', notifiedAt: null, readAt: null,
  });
  async function openList(over: Partial<MessagesOverview> = {}) {
    answers(overview({ countSince: 3, peers: [peer(), peer({ number: 'W-30', name: 'W-30', harness: null, exists: false, count: 1, last: { ...peer().last, state: 'failed', reason: 'conversation_not_found' } })], ...over }));
    const view = await show();
    await click(countButton()!);
    return view;
  }
  const row = (number: string) => document.querySelector<HTMLButtonElement>(`[data-peer="${number}"]`)!;

  it('names the others, their state in words and the count of today', async () => {
    await openList();
    expect(screen.getByRole('dialog')).toHaveTextContent(t('today', { count: 3 }));
    expect(row('W-52')).toHaveTextContent('W-52 ・ Codex');
    for (const words of ['届きました', 'まだ読まれていません']) expect(row('W-52')).toHaveTextContent(words);
    for (const words of ['送れませんでした', '相手の会話がありません']) expect(row('W-30')).toHaveTextContent(words);
    expect(row('W-52')).toHaveFocus();
  });

  it('shows the exchange oldest first, and gives the focus back to the row', async () => {
    mocks.thread.mockResolvedValue({ status: 200, body: [message(2), message(1)] });
    await openList();
    await click(row('W-52'));
    expect(screen.getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['text 1', 'text 2']);
    expect(screen.getByRole('button', { name: t('back') })).toHaveFocus();
    expect(screen.queryByText(t('limit', { count: 100 }))).toBeNull();
    await click(screen.getByRole('button', { name: t('back') }));
    expect(row('W-52')).toHaveFocus();
  });

  it('opens the other conversation, and offers that for none that is gone', async () => {
    await openList();
    await click(row('W-30'));
    expect(screen.queryByRole('button', { name: t('openConversation') })).toBeNull();
    await click(screen.getByRole('button', { name: t('back') }));
    await click(row('W-52'));
    await click(screen.getByRole('button', { name: t('openConversation') }));
    expect(directory.open).toHaveBeenCalled();
  });

  it('says that only the latest 100 are shown', async () => {
    mocks.thread.mockResolvedValue({ status: 200, body: Array.from({ length: 100 }, (_, i) => message(i)) });
    await openList();
    await click(row('W-52'));
    expect(screen.getByText(t('limit', { count: 100 }))).toBeInTheDocument();
  });

  it('is loading, then failed with a way to read again, then empty', async () => {
    mocks.thread.mockImplementationOnce(() => new Promise((resolve) => { setTimeout(() => resolve({ status: 500, body: null }), 5_000); }));
    await openList();
    await click(row('W-52'));
    expect(screen.getByText(i18n.t('common:states.loading') as string)).toBeInTheDocument();
    await pass(5_000);
    mocks.thread.mockResolvedValue({ status: 200, body: [] });
    await click(screen.getByRole('button', { name: i18n.t('chat:retry') as string }));
    expect(screen.getByText(t('empty'))).toBeInTheDocument();
  });

  it('keeps what is shown when a later read fails, and says so', async () => {
    await openList();
    mocks.overview.mockRejectedValue(new Error('offline'));
    await pass(10_000);
    expect(row('W-52')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(t('stale'));
  });
});

describe('when it is read', () => {
  it('reads again as the conversation goes on, no more than every 10 seconds', async () => {
    const view = await show({ signal: 'a' });
    await view.update({ signal: 'b' });
    await view.update({ signal: 'c' });
    expect(mocks.overview).toHaveBeenCalledTimes(1);
    await pass(10_000);
    expect(mocks.overview).toHaveBeenCalledTimes(2);
  });

  it('counts today from the start of the day it is read on', async () => {
    vi.setSystemTime(new Date(2026, 0, 16, 23, 59, 55));
    const view = await show({ signal: 'a' });
    await view.update({ signal: 'b' });
    await pass(10_000);
    expect(mocks.overview.mock.calls.map((call) => call[1])).toEqual([new Date(2026, 0, 16).toISOString(), new Date(2026, 0, 17).toISOString()]);
  });

  it('drops the answer for the conversation that was left', async () => {
    let release!: (value: unknown) => void;
    mocks.overview.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const view = await show();
    mocks.overview.mockResolvedValue({ status: 200, body: overview({ number: 'W-42' }) });
    await view.update({ number: 'W-42' });
    await act(async () => release({ status: 200, body: overview({ peers: [peer()] }) }));
    expect(countButton()).toBeNull();
  });
});
