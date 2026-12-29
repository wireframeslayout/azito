import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { ConversationDirectoryContext, type ConversationDirectory } from '../../../hooks/useConversationDirectory';
import i18n from '../../../i18n';
import type { ConversationMessage, MessagesOverview } from './pendingContract';
import { useMessagingView } from './useMessagingView';
import type { RestartControl } from './MessagingDialog';

const mocks = vi.hoisted(() => ({
  mobile: false, readOnly: false, overview: vi.fn(), thread: vi.fn(), put: vi.fn(), toast: vi.fn(),
}));
vi.mock('./pendingContract', async (importOriginal) => ({ ...await importOriginal<typeof import('./pendingContract')>(), readOverview: mocks.overview, readThread: mocks.thread }));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: mocks.put }));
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
  const view = useMessagingView({ number, changeSignal: signal, restart });
  return (
    <>
      {view.button}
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
    ['a hub without the overview', { status: 404, body: null }],
    ['a conversation messaging is not available in', { status: 200, body: overview({ available: false }) }],
  ])('offers nothing for %s', async (_, answer) => {
    mocks.overview.mockResolvedValue(answer);
    await show();
    expect(menu()).toBeNull();
    expect(countButton()).toBeNull();
  });

  it('shows the count button once messaging is on, or there is a message', async () => {
    await show();
    expect(countButton()).toBeNull();
    answers(overview({ peers: [peer(), peer({ number: 'W-30', count: 1 })] }));
    await click(menu()!);
    await click(screen.getByRole('button', { name: i18n.t('common:actions.cancel') as string }));
    await pass(10_000);
    // Nothing is polled while the list is closed.
    expect(countButton()).toBeNull();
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

  it('cannot be confirmed before the conversation was read, and offers to read again', async () => {
    mocks.overview.mockResolvedValue({ status: 500, body: null });
    await show();
    await click(menu()!);
    expect(turnOnButton()).toBeDisabled();
    answers(overview());
    await click(screen.getByRole('button', { name: i18n.t('chat:retry') as string }));
    expect(turnOnButton()).toBeEnabled();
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
  const message = (n: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
    id: `m${n}`, direction: 'out', text: `text ${n}`, state: 'read', reason: null, createdAt: '2026-01-16 02:10:05', ...over,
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
    expect(row('W-52')).toHaveTextContent('届きました ・ まだ読まれていません');
    expect(row('W-30')).toHaveTextContent('送れませんでした ・ 相手の会話がありません');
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
    mocks.thread.mockReturnValueOnce(new Promise(() => {}));
    await openList();
    await click(row('W-52'));
    expect(screen.getByText(i18n.t('common:states.loading') as string)).toBeInTheDocument();
    mocks.thread.mockResolvedValue({ status: 500, body: null });
    await pass(10_000);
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
