import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { SIDEBAR_KEY } from '../frame/next/sidebar/useSidebarLayout';
import ThreadTree from './ThreadTree';
import { aChat, aThread, at } from './testThreads';

const mocks = vi.hoisted(() => ({
  list: {} as Record<string, unknown>,
  chats: [] as unknown[],
  targets: { activeTabId: null as string | null, watchedThreadId: null as number | null },
  open: vi.fn(),
  refresh: vi.fn(),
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
