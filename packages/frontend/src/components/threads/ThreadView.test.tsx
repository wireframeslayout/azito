import { act, cleanup, fireEvent, within, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import type { NotificationHandlers } from '../../hooks/useNotificationChannel';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { TAB_KINDS } from '../frame/next/tabs/tabKinds';
import { emptyState, openTab, setTabData } from '../frame/next/tabs/tabsState';
import type { TabData } from '../frame/next/tabs/tabTypes';
import ThreadView from './ThreadView';
import { RELOAD_DELAY_MS } from './useThreadDetail';
import type { ThreadConversation, ThreadDetail } from './threadTypes';

const mocks = vi.hoisted(() => ({
  notify: {} as NotificationHandlers,
  readOnly: false,
  openTask: vi.fn(),
  openThread: vi.fn(),
  openActions: vi.fn(),
  openChat: vi.fn(),
  toast: vi.fn(),
  copy: vi.fn(async (_value: string) => {}),
  /** What each conversation was last given. */
  views: new Map<number, { isVisible: boolean; threadTitle?: string; onOpenSession: (id: number, title: string | null) => void }>(),
}));

vi.mock('../actions/useWaitingItems', () => ({ useActionStore: () => ({ requestOpen: vi.fn() }), useOptionalActionStore: () => null, useWaitingList: () => null }));
// Counted here are the reads of the thread; the marks have tests of their own.
vi.mock('./useThreadMarks', () => ({ useThreadMarks: () => null }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
// More than one hook of the view listens: a notice goes to each.
vi.mock('../../hooks/useNotificationChannel', async () => {
  const { useEffect, useId } = await import('react');
  const listeners = new Map<string, NotificationHandlers>();
  const each = (name: keyof NotificationHandlers) => (...args: unknown[]) => {
    for (const handlers of listeners.values()) (handlers[name] as ((...given: unknown[]) => void) | undefined)?.(...args);
  };
  return {
    useNotificationChannel: (handlers: NotificationHandlers) => {
      const id = useId();
      listeners.set(id, handlers);
      useEffect(() => () => { listeners.delete(id); }, [id]);
      mocks.notify = new Proxy({}, { get: (_, name) => each(name as keyof NotificationHandlers) }) as NotificationHandlers;
    },
  };
});
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTask: mocks.openTask }) }));
vi.mock('../../hooks/useWorkspaceCatalog', () => {
  const value = { allProjects: [], allTasks: [], projectsLoaded: true, error: null };
  return { useWorkspaceCatalog: () => value };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../frame/next/useOpenActions', () => ({ useOpenActions: () => mocks.openActions }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: mocks.openChat }) }));
vi.mock('../storage/storageFiles', () => ({ copyText: mocks.copy }));
vi.mock('./ThreadComposer', () => ({ default: () => <p>new conversation form</p> }));
vi.mock('../chat/ChatSessionView', () => ({
  default: function Conversation(props: { sessionId: number; isVisible: boolean; threadTitle?: string; onOpenSession: (id: number, title: string | null) => void }) {
    const [draft, setDraft] = useState('');
    mocks.views.set(props.sessionId, props);
    return <textarea aria-label={`draft ${props.sessionId}`} value={draft} onChange={(e) => setDraft(e.target.value)} />;
  },
}));

const chat = (id: number, more: Partial<ThreadConversation> = {}): ThreadConversation => ({
  id, number: id + 30, title: `Talk ${id}`, projectId: 1, activity: 'idle', archivedAt: null, updatedAt: `2026-01-0${id} 00:00:00`, ...more,
});
const thread = (more: Partial<ThreadDetail> = {}) => ({
  id: 612, title: 'Secret plan', projectId: 1, parentId: null, mainSessionId: 1, archivedAt: null, run: null,
  parent: null, subthreads: [], conversationList: [chat(1), chat(2)], hasAutomation: false, doneFireSubthreads: 0, ...more,
}) as ThreadDetail;

let answer: { status: number; body: unknown };
const reads = () => vi.mocked(callApiWithStatus).mock.calls.length;
const onTitle = vi.fn();
const onClose = vi.fn();
const onSelect = vi.fn();

/** The tab around the view: it keeps the conversation the view writes back. */
function Tab({ first, visible = true }: { first?: number; visible?: boolean }) {
  const [sessionId, setSessionId] = useState(first);
  return (
    <MemoryRouter>
      <HotkeyProvider>
        <button type="button" onClick={() => setSessionId(9)}>ask for 9</button>
        <output>{sessionId ?? 'none'}</output>
        <ThreadView
          open={() => {}} setDirty={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}}
          threadId={612} sessionId={sessionId} isVisible={visible} onTitle={onTitle} onClose={onClose}
          onSelectSession={(id) => { onSelect(id); setSessionId(id); }}
        />
      </HotkeyProvider>
    </MemoryRouter>
  );
}
/** The screen's tab of the thread as it is kept, with a button that asks for a run as a press on a fire does. */
function KeptTab() {
  const asked = { key: 'thread:612', kind: 'thread' as const, title: null, data: { threadId: 612, showRun: 5 } };
  const [state, setState] = useState(() => openTab(emptyState(), { ...asked, data: { threadId: 612 } }));
  const Body = TAB_KINDS.thread.Body;
  const data = (state.tabs[0] as { data: TabData['thread'] }).data;
  return (
    <MemoryRouter>
      <HotkeyProvider>
        <button type="button" onClick={() => setState((current) => openTab(current, asked))}>open run 5</button>
        <Body
          data={data} isVisible open={() => {}} replace={() => {}} close={() => {}} setTitle={() => {}} setDirty={() => {}}
          setData={(next) => setState((current) => setTabData(current, 'thread:612', next))}
          setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}}
        />
      </HotkeyProvider>
    </MemoryRouter>
  );
}
const mount = async (first?: number) => {
  const view = render(<Tab first={first} />);
  await act(async () => {});
  return view;
};
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(name) });
const layer = (id: number) => screen.getByLabelText(`draft ${id}`).closest<HTMLElement>('[role="tabpanel"]')!;
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const notified = (run: () => void) => act(async () => { run(); await vi.advanceTimersByTimeAsync(RELOAD_DELAY_MS); });

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  await i18n.changeLanguage('en');
  answer = { status: 200, body: thread() };
  vi.mocked(callApiWithStatus).mockReset().mockImplementation(async () => answer as never);
  mocks.readOnly = false;
  mocks.views.clear();
  for (const mock of [mocks.openTask, mocks.openChat, mocks.openThread, mocks.toast, mocks.copy, onTitle, onClose, onSelect]) mock.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('has the activity of the thread in its header, and none of it for a device that only reads', async () => {
  const view = await mount();
  expect(screen.getByRole('button', { name: 'Activity' })).toHaveAttribute('aria-expanded', 'false');
  view.unmount();
  mocks.readOnly = true;
  await mount();
  expect(screen.queryByRole('button', { name: 'Activity' })).toBeNull();
});

it('shows the main conversation, writes it to the tab, and names the tab after the thread', async () => {
  await mount();
  expect(onSelect).toHaveBeenCalledWith(1);
  expect(onTitle).toHaveBeenLastCalledWith('Secret plan');
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('#612Secret plan');
  expect(tab('Talk 1')).toHaveAttribute('aria-selected', 'true');
  expect(mocks.views.get(1)).toMatchObject({ isVisible: true, threadTitle: 'Secret plan' });
});

it('keeps what was written in a conversation across a visit to another, and hides the one behind', async () => {
  await mount();
  fireEvent.change(screen.getByLabelText('draft 1'), { target: { value: 'half' } });
  await click(tab('Talk 2'));
  expect(layer(1).style.visibility).toBe('hidden');
  expect(layer(1)).toHaveAttribute('inert');
  // Inherited: `visible` would show it through a hidden tab.
  expect(layer(2).style.visibility).toBe('');
  expect([mocks.views.get(1)!.isVisible, mocks.views.get(2)!.isVisible]).toEqual([false, true]);
  await click(tab('Talk 1'));
  expect(screen.getByLabelText('draft 1')).toHaveValue('half');
});

it('tells a conversation of a tab that is behind that it is not seen', async () => {
  const view = await mount();
  view.rerender(<Tab visible={false} />);
  expect(mocks.views.get(1)!.isVisible).toBe(false);
});

it('moves along the row with the arrows, Home and End', async () => {
  await mount();
  const press = (element: HTMLElement, key: string) => fireEvent.keyDown(element, { key });
  tab('Talk 1').focus();
  press(tab('Talk 1'), 'ArrowRight');
  expect(tab('Talk 2')).toHaveFocus();
  press(tab('Talk 2'), 'ArrowRight');
  expect(tab('Talk 1')).toHaveFocus();
  press(tab('Talk 1'), 'End');
  expect(tab('Talk 2')).toHaveFocus();
  press(tab('Talk 2'), 'Home');
  expect(tab('Talk 1')).toHaveFocus();
  expect(tab('Talk 2')).toHaveAttribute('tabindex', '-1');
});

it('says in words what a conversation is doing', async () => {
  answer.body = thread({ conversationList: [chat(1, { activity: 'waiting' }), chat(2)] });
  await mount();
  expect(tab('Talk 1')).toHaveAccessibleName(/Waiting/i);
});

it('reads an archived conversation from the menu, and then lists it in the row', async () => {
  answer.body = thread({ conversationList: [chat(1), chat(2, { archivedAt: 'x' })] });
  await mount();
  expect(screen.queryByRole('tab', { name: /Talk 2/ })).toBeNull();
  await click(screen.getByRole('button', { name: 'Archived conversations' }));
  await click(screen.getByRole('menuitemradio', { name: /Talk 2/ }));
  expect(tab('Talk 2')).toHaveAttribute('aria-selected', 'true');
});

it('stays on a conversation that is archived while it is looked at', async () => {
  await mount();
  answer.body = thread({ conversationList: [chat(1, { archivedAt: 'x' }), chat(2)] });
  await notified(() => mocks.notify.onAgentSessionUpdated!(1));
  expect(tab('Talk 1')).toHaveAttribute('aria-selected', 'true');
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it('asks for a conversation opened from one as search does: it may be of another thread', async () => {
  await mount();
  await act(async () => { mocks.views.get(1)!.onOpenSession(9, 'Source'); });
  expect(mocks.openChat).toHaveBeenCalledWith(1, 9, 'Source');
  expect(onSelect).not.toHaveBeenCalledWith(9);
});

it('reads again before it gives up a conversation it does not know (a fork)', async () => {
  await mount();
  answer.body = thread({ conversationList: [chat(1), chat(2), chat(9)] });
  await click(screen.getByRole('button', { name: 'ask for 9' }));
  expect(reads()).toBe(2);
  expect(tab('Talk 9')).toHaveAttribute('aria-selected', 'true');
  expect(onSelect).not.toHaveBeenCalledWith(2);
});

it('chooses another for a conversation of another thread, only once a read after the asking says so', async () => {
  await mount(2);
  answer = { status: 500, body: { error: 'down' } };
  await click(screen.getByRole('button', { name: 'ask for 9' }));
  expect(onSelect).not.toHaveBeenCalled();
  answer = { status: 200, body: thread() };
  await click(screen.getByRole('button', { name: 'Reload' }));
  expect(onSelect).toHaveBeenCalledWith(1);
});

it('reads again for a conversation asked for a second time', async () => {
  await mount(2);
  await click(screen.getByRole('button', { name: 'ask for 9' }));
  expect(tab('Talk 1')).toHaveAttribute('aria-selected', 'true');
  answer.body = thread({ conversationList: [chat(1), chat(2), chat(9)] });
  await click(screen.getByRole('button', { name: 'ask for 9' }));
  expect(tab('Talk 9')).toHaveAttribute('aria-selected', 'true');
});

it('reads once for notices that come in a row, and only for its own', async () => {
  answer.body = thread({ parent: { id: 5, title: 'Up' }, subthreads: [{ id: 700 } as ThreadDetail['subthreads'][number]] });
  await mount();
  await notified(() => {
    for (const id of [612, 5, 700]) mocks.notify.onThreadUpdated!(id);
    mocks.notify.onTaskStatus!({ taskId: 612, status: 'done' });
    mocks.notify.onConnected!();
  });
  expect(reads()).toBe(2);
  await notified(() => { mocks.notify.onThreadUpdated!(1); mocks.notify.onTaskStatus!({ taskId: 1, status: 'done' }); });
  expect(reads()).toBe(2);
});

it.each([
  ['a thread with no conversation', () => thread({ conversationList: [] })],
  ['a thread whose conversations are all archived', () => thread({ conversationList: [chat(1, { archivedAt: 'x' })] })],
])('lets go of a conversation of another thread in %s', async (_name, body) => {
  answer.body = body();
  await mount(99);
  expect(screen.getByRole('status', { name: '' })).toHaveTextContent('none');
  expect(onSelect).toHaveBeenLastCalledWith(undefined);
});

it('takes the answers it gets while notices keep coming faster than them', async () => {
  const waiting: ((value: unknown) => void)[] = [];
  vi.mocked(callApiWithStatus).mockImplementation((() => new Promise((resolve) => { waiting.push(resolve); })) as never);
  await mount();
  for (let i = 0; i < 3; i++) await notified(() => mocks.notify.onConnected!());
  // Nothing more is asked while one is under way.
  expect(reads()).toBe(1);
  await act(async () => { waiting[0]({ status: 200, body: thread() }); });
  expect(tab('Talk 1')).toBeInTheDocument();
  expect(reads()).toBe(2);
  await act(async () => { waiting[1]({ status: 200, body: thread({ title: 'Renamed' }) }); });
  expect(onTitle).toHaveBeenLastCalledWith('Renamed');
  expect(reads()).toBe(2);
});

it('says a thread is gone, also over what it had read, and leaves closing to the person', async () => {
  await mount();
  answer = { status: 404, body: { error: 'Thread 612 does not exist', code: 'thread_not_found' } };
  await notified(() => mocks.notify.onConnected!());
  expect(screen.getByText('This thread does not exist')).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  expect(onSelect).toHaveBeenLastCalledWith(undefined);
  await click(screen.getByRole('button', { name: 'Close tab' }));
  expect(onClose).toHaveBeenCalled();
});

it('keeps what it has under a notice when it cannot be read again', async () => {
  await mount();
  answer = { status: 500, body: { error: 'down' } };
  await notified(() => mocks.notify.onConnected!());
  expect(screen.getByRole('alert')).toHaveTextContent('down');
  expect(screen.getByLabelText('draft 1')).toBeInTheDocument();
});

it('shows only the failure when nothing was read', async () => {
  answer = { status: 500, body: { error: 'down' } };
  await mount();
  expect(screen.getByRole('alert')).toHaveTextContent('The thread could not be loaded');
  expect(screen.queryByRole('tablist')).toBeNull();
});

it('shows the form in a thread with no conversation, and opens its run in the current screen', async () => {
  answer.body = thread({ conversationList: [], run: { id: 1, status: 'review', engine: 'legacy', stoppedByPerson: false, nothingMerged: false } });
  await mount();
  expect(screen.getByText('new conversation form')).toBeInTheDocument();
  await click(screen.getByRole('button', { name: 'Open in the current screen' }));
  expect(mocks.openTask).toHaveBeenCalledWith(612, 1);
});

it('points to the menu when every conversation of an open thread is archived', async () => {
  answer.body = thread({ conversationList: [chat(1, { archivedAt: 'x' })] });
  await mount();
  expect(screen.getByText('No active conversations')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Archived conversations' })).toBeInTheDocument();
  expect(onSelect).not.toHaveBeenCalled();
});

it('shows a conversation of an archived thread at once', async () => {
  answer.body = thread({ archivedAt: 'x', conversationList: [chat(1, { archivedAt: 'x' }), chat(2, { archivedAt: 'x' })] });
  await mount();
  expect(screen.getByText('Archived', { selector: 'header span' })).toBeInTheDocument();
  expect(tab('Talk 1')).toHaveAttribute('aria-selected', 'true');
});

it('copies the link of the thread, and says why when it cannot', async () => {
  await mount();
  const copy = async () => {
    await click(screen.getByRole('button', { name: 'Thread menu' }));
    await click(screen.getByRole('menuitem', { name: 'Copy link' }));
  };
  await copy();
  expect(mocks.copy).toHaveBeenCalledWith(`${window.location.origin}/?thread=612`);
  mocks.copy.mockRejectedValueOnce(new Error('Copy failed'));
  await copy();
  expect(mocks.toast).toHaveBeenLastCalledWith('The link could not be copied: Copy failed', { error: true });
});

it('opens the parent of a subthread', async () => {
  answer.body = thread({ parentId: 5, parent: { id: 5, title: 'Up' } });
  await mount();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  await click(screen.getByRole('menuitem', { name: 'Open parent thread' }));
  expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 5, title: 'Up' });
});

it('opens the list of actions of the thread from the menu, also when it is archived', async () => {
  answer.body = thread({ archivedAt: '2026-01-01T00:00:00Z' });
  await mount();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  await click(screen.getByRole('menuitem', { name: 'Actions of this thread' }));
  expect(mocks.openActions).toHaveBeenCalledWith({ threadId: (answer.body as { id: number }).id });
});

it('asks nothing of the hub on a read-only device', async () => {
  mocks.readOnly = true;
  const { container } = await mount(1);
  expect(callApiWithStatus).not.toHaveBeenCalled();
  expect(onTitle).not.toHaveBeenCalled();
  expect(container.innerHTML).not.toContain('Secret plan');
});

/** The view on a narrow screen. */
async function mountNarrow() {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('768px'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  const setHidesRow = vi.fn();
  render(
    <MemoryRouter>
      <HotkeyProvider>
        <ThreadView
          open={() => {}} setDirty={() => {}} setWatched={() => {}} setHidesRow={setHidesRow} closeThrough={() => {}}
          threadId={612} sessionId={1} isVisible onTitle={onTitle} onClose={onClose} onSelectSession={onSelect}
        />
      </HotkeyProvider>
    </MemoryRouter>,
  );
  await act(async () => {});
  return { setHidesRow };
}

it('has "back", activity and the menu in its header on a narrow screen, and "+" in the row of tabs under it', async () => {
  answer = { status: 200, body: thread({ conversationList: [chat(1)] }) };
  const { setHidesRow } = await mountNarrow();
  expect(setHidesRow).toHaveBeenLastCalledWith(true);
  const header = screen.getByRole('banner');
  expect(within(header).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Back', 'Activity', 'Thread menu']);
  expect(screen.getByRole('button', { name: 'Add a tab' }).closest('header')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Chat' })).toBeInTheDocument();
});

it('opens the menu of a narrow screen as a sheet', async () => {
  answer = { status: 200, body: thread({ conversationList: [chat(1)] }) };
  await mountNarrow();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  expect(screen.getByRole('dialog', { name: 'Thread menu' })).toBeInTheDocument();
});

it('takes no click on the header that another button of it was pressed for', async () => {
  answer = { status: 200, body: thread({ conversationList: [chat(1)] }) };
  await mountNarrow();
  const menu = screen.getByRole('button', { name: 'Thread menu' });
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Activity' }), { pointerId: 1, isPrimary: true });
  await click(menu);
  expect(menu).toHaveAttribute('aria-expanded', 'false');
  await click(menu);
  expect(menu).toHaveAttribute('aria-expanded', 'true');
});

it('says a batch holds the thread and refuses to start or archive it, until a notice says it has let go', async () => {
  const parent = { id: 5, title: 'Whole' };
  answer = { status: 200, body: thread({ parentId: 5, parent, batch: { parentThreadId: 5, runId: 2, held: true, state: 'running' } }) };
  let item: object = { threadId: 612, current: { label: 'plan', status: 'confirm' }, waitingItem: { source: 'run_step', id: '9' } };
  vi.mocked(callApiWithStatus).mockImplementation(((route: string) => Promise.resolve(
    route === 'GET /api/threads/:id/workflow-runs/:runId' ? { status: 200, body: { steps: [{ items: [item] }] } } : answer
  )) as never);
  await mount(1);
  // Where the batch is with it, and the answer it waits for.
  expect(screen.getByText('Now: plan')).toBeInTheDocument();
  await click(screen.getByRole('button', { name: 'Answer' }));
  expect(mocks.openActions).toHaveBeenCalledWith({ threadId: 5 });
  expect(screen.getByText('The batch “Whole” is carrying this out')).toBeInTheDocument();
  await click(screen.getByRole('button', { name: 'Open the batch' }));
  expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 5, title: 'Whole', showRun: 2, focus: true });

  await click(screen.getByRole('button', { name: 'Thread menu' }));
  for (const name of [/Start a workflow \(held by a batch\)/, /Archive \(held by a batch\)/]) {
    expect(screen.getByRole('menuitem', { name })).toBeDisabled();
  }
  await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });

  // Done with it and not over yet: it only has to end.
  item = { threadId: 612, current: null, waitingItem: null };
  answer = { status: 200, body: thread({ parentId: 5, parent, batch: { parentThreadId: 5, runId: 2, held: true, state: 'done' } }) };
  await act(async () => { mocks.notify.onThreadUpdated!(5); await vi.advanceTimersByTimeAsync(1_100); });
  expect(screen.getByText('Done in the batch “Whole”. Starting a workflow and archiving are available once the batch ends')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();

  answer = { status: 200, body: thread({ parentId: 5, parent, batch: { parentThreadId: 5, runId: 2, held: false, state: 'done' } }) };
  await act(async () => { mocks.notify.onThreadUpdated!(5); await vi.advanceTimersByTimeAsync(1_100); });
  expect(screen.queryByText(/available once the batch ends/)).toBeNull();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  expect(screen.getByRole('menuitem', { name: 'Start a workflow' })).toBeEnabled();
});

it('reads once a second at most while notices keep coming, and once after the last of them', async () => {
  await mount(1);
  const before = reads();
  for (let n = 0; n < 20; n += 1) await act(async () => { mocks.notify.onThreadUpdated!(612); await vi.advanceTimersByTimeAsync(100); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(reads() - before).toBeGreaterThanOrEqual(2);
  expect(reads() - before).toBeLessThanOrEqual(4);
});

it('shows the form of a plain thread with no conversation without asking about automations', async () => {
  vi.mocked(callApiWithStatus).mockImplementation(((route: string) => (
    route === 'GET /api/automations' ? new Promise(() => {}) : Promise.resolve(answer)
  )) as never);
  answer.body = thread({ conversationList: [] });
  await mount();
  expect(screen.getByText('new conversation form')).toBeInTheDocument();
  expect(vi.mocked(callApiWithStatus).mock.calls.map(([route]) => route)).not.toContain('GET /api/automations');
});

it('brings the run of a fire to the front again after its tab was closed', async () => {
  // Only the thread itself is there to be read: what its workflow tab reads is not what is looked at.
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string) => (
    route === 'GET /api/threads/:id' ? answer : { status: 404, body: { error: 'none' } }
  )) as never);
  render(<KeptTab />);
  await act(async () => {});
  const runTab = () => screen.queryByRole('tab', { name: /Workflow/ });
  await click(screen.getByRole('button', { name: 'open run 5' }));
  expect(runTab()).toHaveAttribute('aria-selected', 'true');
  await click(screen.getByRole('button', { name: /^Close Workflow/ }));
  expect(runTab()).toBeNull();
  await click(screen.getByRole('button', { name: 'open run 5' }));
  expect(runTab()).toHaveAttribute('aria-selected', 'true');
});

/** The rows above a conversation: which there are, where "+" is and where the conversation's buttons go. */
const rowsDrawn = () => ({
  conversationRow: document.querySelector('.thread-conversations') !== null,
  plusInTabs: screen.queryByRole('button', { name: 'Add a tab' })?.closest('.next-tabbar') != null,
  plusElsewhere: screen.queryAllByRole('button', { name: 'Add a tab' }).some((button) => !button.closest('.next-tabbar')),
  buttons: [...document.querySelectorAll('.thread-row-buttons')].map((place) => (place.closest('.thread-conversations') ? 'conversations' : 'tabs')),
});

describe.each([['wide', false], ['narrow', true]] as const)('the rows above a conversation on a %s screen', (_, narrow) => {
  // The tabs an earlier test opened inside the thread are kept.
  beforeEach(() => localStorage.clear());

  it.each([
    ['one of everything', {}, false],
    ['two conversations', { conversationList: [chat(1), chat(2)] }, true],
    ['an archived conversation', { conversationList: [chat(1), chat(2, { archivedAt: 'x' })] }, true],
    ['no conversation', { conversationList: [] }, false],
    ['nothing may be added', { archivedAt: 'x' }, false],
  ] as const)('%s', async (name, more, conversationRow) => {
    answer.body = thread({ conversationList: [chat(1)], ...(more as Partial<ThreadDetail>) });
    await (narrow ? mountNarrow() : mount());
    expect(screen.getByRole('tab', { name: 'Chat' })).toBeInTheDocument();
    expect(rowsDrawn()).toEqual({
      conversationRow,
      plusInTabs: name !== 'nothing may be added',
      plusElsewhere: false,
      // A narrow screen keeps them beside the tabs inside.
      buttons: [conversationRow && !narrow ? 'conversations' : 'tabs'],
    });
  });
});

it('says the name of a conversation named otherwise than its thread on the conversations\' tab', async () => {
  localStorage.clear();
  answer.body = thread({ conversationList: [chat(1)] });
  await mount();
  expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('title', 'Chat · Talk 1 · W-31');
});

it('says the number alone where the conversation has the thread\'s name', async () => {
  localStorage.clear();
  answer.body = thread({ conversationList: [chat(1, { title: 'Secret plan' })] });
  await mount();
  expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('title', 'Chat · W-31');
});
