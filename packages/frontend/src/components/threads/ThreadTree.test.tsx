import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { pressValue } from '../../hooks/usePressGuard';
import { SIDEBAR_KEY, useClosedSections } from '../frame/next/sidebar/useSidebarLayout';
import ThreadTree from './ThreadTree';
import { aChat, aThread, at } from './testThreads';
import { confirmation } from '../actions/testing';

const mocks = vi.hoisted(() => ({
  list: {} as Record<string, unknown>,
  chats: [] as unknown[],
  targets: { activeTabId: null as string | null, watchedThreadId: null as number | null },
  open: vi.fn(),
  refresh: vi.fn(),
  read: vi.fn(),
  listeners: new Set<(id: number) => void>(),
  waiting: null as unknown,
}));
vi.mock('../actions/useWaitingItems', () => ({ useWaitingList: () => mocks.waiting }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: mocks.read }));
// More than one hook of the list listens: a notice goes to each.
vi.mock('../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onThreadUpdated?: (id: number) => void }) => { if (handlers.onThreadUpdated) mocks.listeners.add(handlers.onThreadUpdated); },
}));
vi.mock('../../hooks/useThreads', () => ({ useThreads: () => mocks.list }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => mocks.targets }));
vi.mock('../../hooks/useAgentActivity', () => {
  const activity = { entries: new Map(), finishedEntries: [] };
  return { useAgentActivity: () => activity };
});
vi.mock('../../hooks/useWorkspaceCatalog', () => {
  const catalog = { allProjects: [{ id: 1, name: 'alpha' }, { id: 2, name: 'beta' }] };
  return { useWorkspaceCatalog: () => catalog };
});
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.open }));

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));

const listed = (threads: ReturnType<typeof aThread>[], over: object = {}) => ({
  threads, loaded: true, complete: true, stale: false, error: null, refresh: mocks.refresh, ...over,
});

async function mount() {
  const router = createMemoryRouter([{ path: '*', element: <ThreadTree /> }]);
  const view = render(<RouterProvider router={router} />);
  return { ...view, router, redraw: () => act(async () => { await router.navigate(`/?r=${Math.random()}`, { replace: true }); }) };
}
const items = () => screen.getAllByRole('treeitem');
const names = () => items().map((item) => item.querySelector('.thread-row-title')?.textContent ?? item.textContent);
const item = (name: string) => items()[names().indexOf(name)];
const key = (name: string) => act(async () => { fireEvent.keyDown(document.activeElement!, { key: name }); });
const focused = () => names()[items().indexOf(document.activeElement as HTMLElement)];

beforeEach(async () => {
  localStorage.clear();
  mocks.chats = [];
  mocks.waiting = null;
  mocks.targets = { activeTabId: null, watchedThreadId: null };
  mocks.open.mockClear();
  mocks.list = listed([aThread(1), aThread(2, { projectId: null, title: '' }), aThread(3, { parentId: 1, projectId: 1 }), aThread(4, { parentId: 1, projectId: 2, lastActivityAt: at(0) })]);
  await i18n.changeLanguage('en');
});

it('shows the title and the project, and a subthread its project only when it differs', async () => {
  await mount();
  expect(names()).toEqual(['thread 1', '#2']);
  expect(item('#2')).toHaveTextContent('Cross-project');
  expect(item('#2')).not.toHaveAttribute('aria-expanded');
  await act(async () => { fireEvent.click(item('thread 1').querySelector('.thread-row-toggle')!); });
  expect(mocks.open).not.toHaveBeenCalled();
  expect(item('thread 3').textContent).toBe('thread 3');
  expect(item('thread 4')).toHaveTextContent('beta');
});

it('opens a thread, and a conversation in its thread, and keeps what was opened by number alone', async () => {
  mocks.chats = [aChat(11, 2), aChat(12, 2, { owner: 'cli' })];
  await mount();
  await act(async () => { fireEvent.click(item('thread 1')); });
  expect(mocks.open).toHaveBeenLastCalledWith({ threadId: 1, title: 'thread 1' });
  await act(async () => { fireEvent.click(item('#2').querySelector('.thread-row-toggle')!); });
  expect(item('chat 12')).toHaveTextContent('W-12CLI');
  await act(async () => { fireEvent.click(item('chat 11')); });
  expect(mocks.open).toHaveBeenLastCalledWith({ threadId: 2, sessionId: 11 });
  expect(JSON.parse(localStorage.getItem(SIDEBAR_KEY)!)).toEqual({ v: 1, openThreads: [2] });
});

it('lets go of numbers that are not listed only when the whole list was read', async () => {
  localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ v: 1, width: 300, openThreads: [99] }));
  mocks.list = { ...mocks.list, complete: false };
  const view = await mount();
  await act(async () => { fireEvent.click(item('thread 1').querySelector('.thread-row-toggle')!); });
  expect(JSON.parse(localStorage.getItem(SIDEBAR_KEY)!)).toEqual({ v: 1, width: 300, openThreads: [99, 1] });
  mocks.list = { ...mocks.list, complete: true };
  await view.redraw();
  await act(async () => { fireEvent.click(item('thread 1').querySelector('.thread-row-toggle')!); });
  expect(JSON.parse(localStorage.getItem(SIDEBAR_KEY)!).openThreads).toEqual([]);
});

it('marks what is looked at, on the nearest row that is drawn', async () => {
  mocks.targets = { activeTabId: 'thread:3', watchedThreadId: 3 };
  await mount();
  expect(item('thread 1')).toHaveAttribute('aria-selected', 'true');
  expect(item('thread 1')).toHaveAttribute('tabindex', '0');
});

it('does not move rows under the pointer, and puts them in order once it has left', async () => {
  const view = await mount();
  mouseIn();
  // By activity the second is now first: it stays where it was.
  mocks.list = listed([aThread(1, { lastActivityAt: at(1) }), aThread(2, { lastActivityAt: at(200) })]);
  await view.redraw();
  expect(names()).toEqual(['thread 1', 'thread 2']);
  await act(async () => { fireEvent.pointerLeave(screen.getByRole('tree')); });
  expect(names()).toEqual(['thread 2', 'thread 1']);
});

const redrawWith = async (view: Awaited<ReturnType<typeof mount>>, threads: ReturnType<typeof aThread>[]) => {
  mocks.list = listed(threads);
  await view.redraw();
};
/** jsdom has no `PointerEvent`: the pointer type is put on the event that React reads enter and leave from. */
const mouseIn = () => fireEvent(screen.getByRole('tree'), Object.assign(new MouseEvent('pointerover', { bubbles: true }), { pointerType: 'mouse' }));

it('opens what a finger pressed when the order changes under it before the click', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const view = await mount();
  const second = [aThread(1, { lastActivityAt: at(1) }), aThread(2, { lastActivityAt: at(2) })];
  await redrawWith(view, second);
  // The first row is now thread 2.
  const pressed = items()[0];
  fireEvent.pointerDown(pressed, { pointerType: 'touch' });
  await redrawWith(view, [aThread(1, { lastActivityAt: at(300) }), aThread(2, { lastActivityAt: at(2) })]);
  fireEvent.pointerUp(pressed, { pointerType: 'touch' });
  fireEvent.pointerLeave(screen.getByRole('tree'), { pointerType: 'touch' });
  await view.redraw();
  // The click comes in a task of its own, on whatever is in that place now.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  await act(async () => { fireEvent.click(items()[0]); });
  expect(mocks.open).toHaveBeenCalledTimes(1);
  expect(mocks.open.mock.calls[0][0]).toMatchObject({ threadId: 2 });
  vi.useRealTimers();
});

it('opens the row that was pressed when the click lands on another one', async () => {
  await mount();
  fireEvent.pointerDown(item('#2'), { pointerType: 'touch' });
  await act(async () => { fireEvent.click(item('thread 1')); });
  expect(mocks.open).toHaveBeenCalledTimes(1);
  expect(mocks.open.mock.calls[0][0]).toMatchObject({ threadId: 2 });
});

it('opens nothing, and says so, when what was pressed is gone by the click', async () => {
  const view = await mount();
  fireEvent.pointerDown(item('#2'), { pointerType: 'touch' });
  await redrawWith(view, [aThread(1)]);
  await act(async () => { fireEvent.click(item('thread 1')); });
  expect(mocks.open).not.toHaveBeenCalled();
  expect(screen.getByText('That row is no longer there.')).toBeInTheDocument();
});

it('adds and removes no row under the mouse, and does both once it has left', async () => {
  mocks.list = listed([aThread(1), aThread(2), aThread(3, { parentId: 2 })]);
  localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ v: 1, openThreads: [2] }));
  const view = await mount();
  expect(names()).toEqual(['thread 2', 'thread 3', 'thread 1']);
  mouseIn();
  await redrawWith(view, [aThread(1), aThread(2), aThread(4, { parentId: 2 }), aThread(5)]);
  expect(names()).toEqual(['thread 2', 'thread 3', 'thread 1']);
  expect(item('thread 3')).toHaveAttribute('aria-disabled', 'true');
  await act(async () => { fireEvent.click(item('thread 3')); });
  expect(mocks.open).not.toHaveBeenCalled();
  await act(async () => { fireEvent.pointerLeave(screen.getByRole('tree')); });
  expect(names()).toEqual(['thread 5', 'thread 2', 'thread 4', 'thread 1']);
});

it('keeps the place of a conversation that left, and shows new content, under the mouse', async () => {
  mocks.chats = [aChat(11, 1), aChat(12, 1)];
  localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ v: 1, openThreads: [1] }));
  mocks.list = listed([aThread(1), aThread(2)]);
  const view = await mount();
  mouseIn();
  mocks.chats = [aChat(11, 1, { title: 'renamed' })];
  await redrawWith(view, [aThread(1), aThread(2)]);
  expect(names()).toEqual(['thread 2', 'thread 1', 'chat 12', 'renamed']);
  expect(item('chat 12')).toHaveAttribute('aria-disabled', 'true');
});

it('opens nothing for a press that began outside the list, and holds on to nothing', async () => {
  const router = createMemoryRouter([{ path: '*', element: <><button data-press={pressValue('nav', 'environments')}>outside</button><button>plain</button><ThreadTree /></> }]);
  render(<RouterProvider router={router} />);
  for (const name of ['outside', 'plain']) {
    fireEvent.pointerDown(screen.getByRole('button', { name }), { pointerId: 1, isPrimary: true });
    fireEvent.pointerUp(screen.getByRole('button', { name }), { pointerId: 1 });
    await act(async () => { fireEvent.click(item('thread 1')); });
    expect(mocks.open).not.toHaveBeenCalled();
  }
  expect(screen.queryByText('That row is no longer there.')).toBeNull();
  fireEvent.pointerDown(item('thread 1'), { pointerId: 1, isPrimary: true });
  await act(async () => { fireEvent.click(item('thread 1')); });
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

const waiting = { openActions: { confirm: 1, todo: 0 } };
const markOfRow = (name: string) => item(name).querySelector('.thread-mark .sr-only')?.textContent;

it('puts the mark of a subthread that is not drawn yet on its parent, and counts a drawn one once', async () => {
  localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ v: 1, openThreads: [1] }));
  mocks.list = listed([aThread(1, waiting), aThread(3, { parentId: 1, ...waiting })]);
  const view = await mount();
  expect(markOfRow('thread 1')).toContain('1');
  mouseIn();
  await redrawWith(view, [aThread(1, waiting), aThread(3, { parentId: 1, ...waiting }), aThread(4, { parentId: 1, ...waiting })]);
  expect(names()).toEqual(['thread 1', 'thread 3']);
  expect(markOfRow('thread 1')).toBe('Waiting for you: 2');
  expect(markOfRow('thread 3')).toBe('Waiting for you: 1');
  await act(async () => { fireEvent.pointerLeave(screen.getByRole('tree')); });
  expect(markOfRow('thread 1')).toBe('Waiting for you: 1');
});

it('puts what waits among the rows under "more" on that row while they are held', async () => {
  const eight = Array.from({ length: 8 }, (_, i) => aThread(i + 1));
  mocks.list = listed(eight);
  const view = await mount();
  const more = () => screen.getByRole('treeitem', { name: /more/ });
  expect(more().querySelector('.thread-mark')).toBeNull();
  mouseIn();
  await redrawWith(view, [aThread(1, waiting), ...eight.slice(1), aThread(9, waiting)]);
  expect(more().querySelector('.thread-mark .sr-only')?.textContent).toBe('Waiting for you: 2');
  await act(async () => { fireEvent.pointerLeave(screen.getByRole('tree')); });
  expect(more().querySelector('.thread-mark')).toBeNull();
});

const byActivity = (first: number, second: number) => [aThread(1, { lastActivityAt: at(first) }), aThread(2, { lastActivityAt: at(second) })];

it('does not move rows under a mouse that only moves over it, without having been seen to enter', async () => {
  const view = await mount();
  fireEvent(screen.getByRole('tree'), Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType: 'mouse' }));
  mocks.list = listed([aThread(1, { lastActivityAt: at(1) }), aThread(2, { lastActivityAt: at(200) })]);
  await view.redraw();
  expect(names()).toEqual(['thread 1', 'thread 2']);
});

it.each([
  ['a click', async () => { await act(async () => { fireEvent.click(item('thread 1')); }); }],
  ['Enter', async () => { await key('Enter'); }],
])('lets go of the order the arrows held once a row is opened with %s, and keeps the focus on that row', async (_name, openRow) => {
  mocks.list = listed(byActivity(20, 10));
  const view = await mount();
  act(() => item('thread 2').focus());
  await key('ArrowUp');
  await redrawWith(view, byActivity(20, 30));
  expect(names()).toEqual(['thread 1', 'thread 2']);
  await openRow();
  expect(names()).toEqual(['thread 2', 'thread 1']);
  expect(focused()).toBe('thread 1');
});

it('applies what waited once the mouse has rested, after a press that is going on', async () => {
  vi.useFakeTimers();
  mocks.list = listed(byActivity(20, 10));
  const view = await mount();
  mouseIn();
  await redrawWith(view, byActivity(20, 30));
  act(() => { vi.advanceTimersByTime(2_000); });
  fireEvent(screen.getByRole('tree'), Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType: 'mouse' }));
  act(() => { vi.advanceTimersByTime(2_000); });
  expect(names()).toEqual(['thread 1', 'thread 2']);
  fireEvent.pointerDown(item('thread 1'), { pointerId: 1, isPrimary: true });
  act(() => { vi.advanceTimersByTime(2_000); });
  expect(names()).toEqual(['thread 1', 'thread 2']);
  await act(async () => { fireEvent.click(item('thread 1')); });
  await act(async () => { vi.advanceTimersByTime(0); });
  expect(names()).toEqual(['thread 2', 'thread 1']);
  // Held again, in the new order.
  await redrawWith(view, byActivity(40, 30));
  expect(names()).toEqual(['thread 2', 'thread 1']);
  vi.useRealTimers();
});

it.each([
  ['the mouse', async () => { mouseIn(); }],
  ['the arrows', async () => { act(() => item('thread 2').focus()); await key('ArrowUp'); }],
])('shows each later change 3 seconds after it comes while %s is left still', async (_name, hold) => {
  vi.useFakeTimers();
  mocks.list = listed(byActivity(20, 10));
  const view = await mount();
  await hold();
  await act(async () => { vi.advanceTimersByTime(10_000); });
  for (const [first, second, expected] of [[20, 30, ['thread 2', 'thread 1']], [40, 30, ['thread 1', 'thread 2']]] as const) {
    const before = names();
    await redrawWith(view, byActivity(first, second));
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(names()).toEqual(before);
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(names()).toEqual(expected);
  }
  vi.useRealTimers();
});

it('is worked with the arrows and Enter, with one tab stop', async () => {
  await mount();
  act(() => item('thread 1').focus());
  await key('ArrowRight');
  expect(names()).toEqual(['thread 1', 'thread 3', 'thread 4', '#2']);
  await key('ArrowRight');
  expect(focused()).toBe('thread 3');
  await key('Enter');
  expect(mocks.open).toHaveBeenLastCalledWith({ threadId: 3, title: 'thread 3' });
  await key('ArrowLeft');
  expect(focused()).toBe('thread 1');
  await key('ArrowLeft');
  expect(names()).toEqual(['thread 1', '#2']);
  await key('ArrowDown');
  expect(focused()).toBe('#2');
  expect(items().filter((element) => element.tabIndex === 0)).toHaveLength(1);
});

it('holds the order while the arrows are in use, until the focus leaves', async () => {
  const view = await mount();
  act(() => item('thread 1').focus());
  await key('ArrowDown');
  mocks.list = listed([aThread(1, { lastActivityAt: at(1) }), aThread(2, { lastActivityAt: at(200) })]);
  await view.redraw();
  expect(names()).toEqual(['thread 1', 'thread 2']);
  await act(async () => { (document.activeElement as HTMLElement).blur(); });
  expect(names()).toEqual(['thread 2', 'thread 1']);
});

it('puts the keyboard on a near row when its own goes away', async () => {
  mocks.list = listed([aThread(1), aThread(2), aThread(3)]);
  const view = await mount();
  act(() => item('thread 2').focus());
  mocks.list = listed([aThread(1), aThread(3)]);
  await view.redraw();
  expect(focused()).toBe('thread 1');
});

it('draws few rows of 500 threads and 1,000 conversations, and more on request', async () => {
  mocks.list = listed(Array.from({ length: 500 }, (_, i) => aThread(i + 1, { lastActivityAt: at(i) })));
  mocks.chats = Array.from({ length: 1000 }, (_, i) => aChat(i + 1, (i % 500) + 1));
  await mount();
  expect(items()).toHaveLength(8);
  await act(async () => { fireEvent.click(screen.getByRole('treeitem', { name: '493 more' })); });
  expect(items()).toHaveLength(58);
});

it('shows nothing for a moment, then the shape of rows while the first read goes on', async () => {
  vi.useFakeTimers();
  mocks.list = listed([], { loaded: false });
  const { container } = await mount();
  expect(container).toBeEmptyDOMElement();
  act(() => { vi.advanceTimersByTime(300); });
  expect(screen.getByRole('status')).toHaveTextContent('Loading');
  vi.useRealTimers();
});

it('says why it has never been read, with another try', async () => {
  mocks.list = listed([], { loaded: false, error: 'offline' });
  await mount();
  expect(screen.getByText('offline')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(mocks.refresh).toHaveBeenCalled();
});

it('keeps an old list with a note, and says when there is no thread', async () => {
  mocks.list = listed([aThread(1)], { stale: true, error: 'offline' });
  const view = await mount();
  expect(screen.getByRole('status')).toHaveTextContent('Not up to date');
  mocks.list = listed([]);
  await view.redraw();
  expect(screen.getByText('No threads yet')).toBeInTheDocument();
});

it('lists the threads of one project, or of none, without repeating its name, and shares what is open', async () => {
  mocks.list = listed([aThread(1), aThread(2, { projectId: null, title: '' }), aThread(3, { parentId: 1, projectId: 1 }), aThread(4, { parentId: 1, projectId: 2 })]);
  const router = createMemoryRouter([{
    path: '*',
    element: (
      <>
        <section aria-label="all"><ThreadTree /></section>
        <section aria-label="one"><ThreadTree projectId={1} /></section>
        <section aria-label="none"><ThreadTree projectId={null} /></section>
      </>
    ),
  }]);
  render(<RouterProvider router={router} />);
  const list = (name: string) => within(screen.getByRole('region', { name }));
  expect(list('one').getAllByRole('treeitem').map((row) => row.textContent)).toEqual(['thread 1']);
  expect(list('none').getAllByRole('treeitem')).toHaveLength(1);
  expect(list('none').queryByText('Cross-project')).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(list('one').getByRole('treeitem').querySelector('.thread-row-toggle')!); });
  expect(list('all').getByRole('treeitem', { name: /thread 1/ })).toHaveAttribute('aria-expanded', 'true');
});

const anAutomation = (over: object = {}) => ({
  enabled: true, pausedReason: null, nextRunAt: null, timeZone: null, waitingApproval: 0, lastFailure: null, ...over,
});

it('lists automations apart and says in words how each stands', async () => {
  mocks.list = listed([
    aThread(1),
    aThread(5, { title: 'nightly', automation: anAutomation({ waitingApproval: 2, lastFailure: 'failed' }) }),
    aThread(6, { title: 'halted', automation: anAutomation({ enabled: false, pausedReason: 'failures' }) }),
    aThread(8, { parentId: 5, title: 'run at work' }),
  ]);
  const view = await mount();
  // What moved last stands first: a run counts for its automation.
  expect(names()).toEqual(['thread 1', 'nightly', 'halted']);
  expect(view.container.querySelector('.thread-group-heading')).toHaveTextContent('Automations');
  expect(item('nightly')).toHaveTextContent('Enabled');
  expect(item('nightly')).toHaveTextContent('2 to approve');
  expect(item('nightly')).toHaveTextContent('Last run failed');
  expect(item('halted')).toHaveTextContent('Disabled after a problem');
  expect(item('nightly')).toHaveAttribute('aria-posinset', '2');
  expect(item('nightly')).toHaveAttribute('aria-setsize', '3');
  await act(async () => { fireEvent.click(item('nightly').querySelector('.thread-row-toggle')!); });
  expect(names()).toContain('run at work');
});

it('hides nothing of what the hub lists: which runs stay is the hub\'s to say', async () => {
  mocks.list = listed([
    aThread(5, { title: 'nightly', automation: anAutomation() }),
    aThread(7, { parentId: 5, title: 'a run the hub kept' }),
  ]);
  await mount();
  await act(async () => { fireEvent.click(item('nightly').querySelector('.thread-row-toggle')!); });
  expect(names()).toContain('a run the hub kept');
});

it('adds the run being looked at under its automation, where the list does not hold it', async () => {
  mocks.list = listed([aThread(5, { title: 'nightly', automation: anAutomation() })]);
  mocks.targets = { activeTabId: 'thread:7', watchedThreadId: 7 };
  mocks.read.mockResolvedValue({ status: 200, body: aThread(7, { parentId: 5, title: 'a finished run' }) });
  await mount();
  await act(async () => {});
  await act(async () => { fireEvent.click(item('nightly').querySelector('.thread-row-toggle')!); });
  expect(mocks.read).toHaveBeenCalledWith('GET /api/threads/:id', { params: { id: '7' } });
  expect(item('a finished run')).toHaveAttribute('aria-selected', 'true');
});

it('reads the run being looked at no more than once a second however often it is told, and not while unseen', async () => {
  vi.useFakeTimers();
  mocks.list = listed([aThread(5, { title: 'nightly', automation: anAutomation() })]);
  mocks.targets = { activeTabId: 'thread:7', watchedThreadId: 7 };
  mocks.read.mockReset().mockResolvedValue({ status: 200, body: aThread(7, { parentId: 5, title: 'a finished run' }) });
  // Of the lists drawn by earlier tests too.
  mocks.listeners.clear();
  await mount();
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  const reads = () => mocks.read.mock.calls.length;
  const passed = () => act(() => vi.advanceTimersByTimeAsync(1_000));
  const tell = (times: number) => act(() => { for (let n = 0; n < times; n += 1) mocks.listeners.forEach((listener) => listener(7)); });
  let before = reads();
  await tell(5);
  expect(reads()).toBe(before);
  await passed();
  expect(reads()).toBe(before + 1);

  const shown = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  before = reads();
  await tell(3);
  await passed();
  expect(reads()).toBe(before);
  shown.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(reads()).toBe(before + 1);
  shown.mockRestore();
  vi.useRealTimers();
});

const onAdd = vi.fn();
function Sectioned() {
  const sections = useClosedSections();
  return <ThreadTree sections={{ ...sections, threadsMenu: null, onAddAutomation: onAdd }} />;
}
async function mountSectioned() {
  const router = createMemoryRouter([{ path: '*', element: <Sectioned /> }]);
  render(<RouterProvider router={router} />);
  return { redraw: () => act(async () => { await router.navigate(`/?r=${Math.random()}`, { replace: true }); }) };
}
const heading = (name: string) => screen.getByRole('button', { name });

it('folds each of its two parts under a heading, and keeps that on the device', async () => {
  await mountSectioned();
  expect(screen.getByRole('tree', { name: 'Threads' })).toBeInTheDocument();
  expect(screen.getByText('No automations')).toBeInTheDocument();
  await act(async () => { fireEvent.click(heading('Threads')); });
  expect(heading('Threads')).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('tree')).toBeNull();
  expect(JSON.parse(localStorage.getItem(SIDEBAR_KEY)!)).toMatchObject({ closedSections: ['threads'] });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add an automation' })); });
  expect(onAdd).toHaveBeenCalled();
});

it('names a row by what it shows, and reaches its menu by a button that is no part of the name', async () => {
  await mountSectioned();
  const row = screen.getByRole('treeitem', { name: /thread 1/ });
  expect(row).not.toHaveAccessibleName(/Menu of/);
  const more = within(row).getByRole('button', { name: 'Menu of thread 1' });
  expect(more).toHaveAttribute('tabindex', row.getAttribute('tabindex')!);
  await act(async () => { fireEvent.click(more); });
  expect(mocks.open).not.toHaveBeenCalled();
  expect(screen.getByRole('menuitem', { name: 'Open' })).toBeInTheDocument();
});

it('does what the press began on, although a row arrives above and the click lands elsewhere', async () => {
  const { redraw } = await mountSectioned();
  fireEvent.pointerDown(heading('Automations'), { pointerId: 1, isPrimary: true });
  mocks.list = listed([aThread(5), aThread(1)]);
  await redraw();
  await act(async () => { fireEvent.click(screen.getByRole('treeitem', { name: /thread 1/ })); });
  expect(mocks.open).not.toHaveBeenCalled();
  expect(heading('Automations')).toHaveAttribute('aria-expanded', 'false');
});

describe('what waits in a thread, as rows under it', () => {
  const waiting = (...items: ReturnType<typeof confirmation>[]) => ({ items, held: [], unavailable: [], total: items.length, receivedAt: 0 });
  const inSub = (id: number) => confirmation(id, { threadId: 3, thread: { id: 3, title: 'thread 3', parent: { id: 1, title: 'thread 1' } } });
  const rowNames = () => items().map((row) => row.textContent);
  const openFirst = () => act(async () => { fireEvent.click(item('thread 1').querySelector('.thread-row-toggle')!); });

  it('counts the sub-threads, stands only under the thread at the top, and asks for its tab', async () => {
    mocks.waiting = waiting(confirmation(1), inSub(2), confirmation(3, { kind: 'todo', choices: [] }));
    await mount();
    expect(names()).toEqual(['thread 1', '#2']);
    await openFirst();
    expect(rowNames().slice(1, 3)).toEqual(['Confirm2', 'To-do1']);
    expect(rowNames().filter((name) => name?.startsWith('Confirm'))).toHaveLength(1);
    await act(async () => { fireEvent.click(items()[1]); });
    expect(mocks.open.mock.calls[0][0]).toMatchObject({ threadId: 1, showActions: 'confirm' });
  });

  it('says no number of its own on an open thread, whose rows say what waits', async () => {
    mocks.list = listed([aThread(1, { openActions: { confirm: 1, todo: 0 } }), aThread(3, { parentId: 1, openActions: { confirm: 2, todo: 0 } })]);
    mocks.waiting = waiting(confirmation(1), inSub(2), inSub(4));
    await mount();
    const badge = () => item('thread 1').querySelector('.thread-mark.is-mine')?.textContent ?? null;
    expect(badge()).toContain('3');
    await openFirst();
    expect(badge()).toBeNull();
  });

  it('shows the thread looked at open, and keeps it folded once folded until another is looked at', async () => {
    mocks.waiting = waiting(confirmation(1, { threadId: 2, thread: { id: 2, title: '', parent: null } }));
    mocks.targets = { activeTabId: 'thread:2', watchedThreadId: 2 };
    const view = await mount();
    const viewedRow = () => item('#2');
    expect(viewedRow()).toHaveAttribute('aria-expanded', 'true');
    await act(async () => { fireEvent.click(viewedRow().querySelector('.thread-row-toggle')!); });
    await view.redraw();
    expect(viewedRow()).toHaveAttribute('aria-expanded', 'false');
    mocks.targets = { activeTabId: 'thread:1', watchedThreadId: 1 };
    await view.redraw();
    mocks.targets = { activeTabId: 'thread:2', watchedThreadId: 2 };
    await view.redraw();
    expect(viewedRow()).toHaveAttribute('aria-expanded', 'true');
    // Opened by itself, it is not among what the person opened.
    expect(JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? '{}').openThreads ?? []).not.toContain(2);
  });

  it('adds no row under a finger, and opens what was pressed', async () => {
    mocks.waiting = waiting(confirmation(3, { kind: 'todo', choices: [] }));
    const view = await mount();
    await openFirst();
    const pressed = items()[1];
    fireEvent.pointerDown(pressed, { pointerType: 'touch' });
    mocks.waiting = waiting(confirmation(1), confirmation(3, { kind: 'todo', choices: [] }));
    await view.redraw();
    expect(items()[1]).toBe(pressed);
    await act(async () => { fireEvent.click(items()[2]); });
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(mocks.open.mock.calls[0][0]).toMatchObject({ threadId: 1, showActions: 'todo' });
  });
});
