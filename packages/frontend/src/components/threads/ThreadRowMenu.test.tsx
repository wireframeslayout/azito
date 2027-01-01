// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ThreadTree from './ThreadTree';
import { aChat, aThread, at } from './testThreads';

const mocks = vi.hoisted(() => ({
  list: {} as Record<string, unknown>,
  chats: [] as unknown[],
  mobile: false,
  open: vi.fn(),
  confirm: vi.fn(async (_options: { message: string }) => true),
  api: vi.fn(),
  fallback: null as HTMLElement | null,
}));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: mocks.api }));
vi.mock('../../hooks/useThreads', () => ({ useThreads: () => mocks.list }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ activeTabId: null, watchedThreadId: null }) }));
vi.mock('../../hooks/useAgentActivity', () => {
  const activity = { entries: new Map(), finishedEntries: [] };
  return { useAgentActivity: () => activity };
});
vi.mock('../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [] }) }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.open }));

const listed = (threads: ReturnType<typeof aThread>[]) => ({
  threads, loaded: true, complete: true, stale: false, error: null, refresh: () => {},
});
const detail = (id: number) => ({ ...aThread(id), parent: null, subthreads: [], conversationList: [], hasAutomation: false, doneFireSubthreads: 0 });

async function mount() {
  const router = createMemoryRouter([{ path: '*', element: <ThreadTree fallbackFocus={() => mocks.fallback} /> }]);
  render(<HotkeyProvider><RouterProvider router={router} /></HotkeyProvider>);
  return () => act(async () => { await router.navigate(`/?r=${Math.random()}`, { replace: true }); });
}
const item = (name: string) => screen.getAllByRole('treeitem').find((row) => row.querySelector('.thread-row-title')?.textContent === name)!;
const entries = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((entry) => entry.textContent);
const choose = (name: string) => act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })); });
const contextMenu = (name: string) => act(async () => { fireEvent.contextMenu(item(name), { clientX: 10, clientY: 10 }); });
const THREAD_ENTRIES = ['Open', 'Rename', 'Copy link', 'Archive'];

beforeEach(async () => {
  localStorage.clear();
  mocks.chats = [];
  mocks.mobile = false;
  mocks.open.mockClear();
  mocks.confirm.mockClear();
  mocks.api.mockReset();
  mocks.list = listed([aThread(1), aThread(2, { lastActivityAt: at(1) })]);
  await i18n.changeLanguage('en');
});

it('opens by the right button, by Shift+F10, by the menu key and by the "⋯", without opening the thread', async () => {
  await mount();
  await contextMenu('thread 1');
  expect(entries()).toEqual(THREAD_ENTRIES);
  await act(async () => { fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' }); });
  for (const key of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }]) {
    await act(async () => { item('thread 1').focus(); });
    await act(async () => { fireEvent.keyDown(item('thread 1'), key); });
    expect(entries()).toEqual(THREAD_ENTRIES);
    await act(async () => { fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' }); });
    expect(document.activeElement).toBe(item('thread 1'));
  }
  await act(async () => { fireEvent.click(item('thread 1').querySelector('.thread-row-more')!); });
  expect(entries()).toEqual(THREAD_ENTRIES);
  expect(mocks.open).not.toHaveBeenCalled();
});

it('opens the menu of the row whose "⋯" was pressed when the click lands on another one', async () => {
  await mount();
  const more = (name: string) => item(name).querySelector('.thread-row-more')!;
  fireEvent.pointerDown(more('thread 2'), { pointerType: 'touch' });
  await act(async () => { fireEvent.click(more('thread 1')); });
  await choose('Open');
  expect(mocks.open).toHaveBeenCalledWith({ threadId: 2, title: 'thread 2' });
});

it('opens by a long press', async () => {
  vi.useFakeTimers();
  await mount();
  fireEvent.touchStart(item('thread 2'), { touches: [{ clientX: 5, clientY: 5 }] });
  await act(async () => { vi.advanceTimersByTime(600); });
  expect(entries()).toEqual(THREAD_ENTRIES);
  vi.useRealTimers();
});

it('offers a conversation only to be opened', async () => {
  mocks.chats = [aChat(11, 1), aChat(12, 1)];
  await mount();
  await act(async () => { fireEvent.click(item('thread 1').querySelector('.thread-row-toggle')!); });
  await contextMenu('chat 11');
  expect(entries()).toEqual(['Open']);
  await choose('Open');
  expect(mocks.open).toHaveBeenCalledWith({ threadId: 1, sessionId: 11 });
});

it('stays open, holds the order, and acts on the same thread while the list is read again', async () => {
  const redraw = await mount();
  await contextMenu('thread 1');
  const before = screen.getAllByRole('treeitem').map((row) => row.textContent);
  mocks.list = listed([aThread(1), aThread(2, { lastActivityAt: at(200) }), aThread(3, { lastActivityAt: at(300) })]);
  await redraw();
  expect(screen.getAllByRole('treeitem').map((row) => row.textContent).slice(0, 2)).toEqual(before);
  await choose('Open');
  expect(mocks.open).toHaveBeenCalledWith({ threadId: 1, title: 'thread 1' });
});

it('names the thread in the confirmation, and says why one that is gone cannot be archived', async () => {
  mocks.api.mockResolvedValueOnce({ status: 200, body: detail(1) }).mockResolvedValue({ status: 200, body: {} });
  await mount();
  await contextMenu('thread 1');
  await choose('Archive');
  expect(mocks.confirm.mock.calls[0][0].message).toContain('#1 thread 1');

  mocks.api.mockResolvedValue({ status: 404, body: { error: 'gone', code: 'thread_not_found' } });
  await contextMenu('thread 2');
  await choose('Archive');
  expect(screen.getByRole('alert')).toHaveTextContent('This thread does not exist');
});

it('moves the focus to a near row once the archived one has left, and out of the list after the last', async () => {
  mocks.api.mockImplementation(async (route: string, request: { params: { id: string } }) => ({
    status: 200, body: route.startsWith('GET') ? detail(Number(request.params.id)) : {},
  }));
  mocks.fallback = document.body.appendChild(document.createElement('button'));
  const redraw = await mount();
  await act(async () => { item('thread 2').focus(); });
  await contextMenu('thread 2');
  await choose('Archive');
  await act(async () => { (document.activeElement as HTMLElement).blur(); });
  mocks.list = listed([aThread(1)]);
  await redraw();
  expect(document.activeElement).toBe(item('thread 1'));

  await contextMenu('thread 1');
  await choose('Archive');
  await act(async () => { (document.activeElement as HTMLElement).blur(); });
  mocks.list = listed([]);
  await redraw();
  expect(document.activeElement).toBe(mocks.fallback);
  mocks.fallback.remove();
});

it('is a sheet on a narrow screen', async () => {
  mocks.mobile = true;
  await mount();
  await contextMenu('thread 1');
  const sheet = screen.getByRole('dialog', { name: 'thread 1' });
  expect(within(sheet).getAllByRole('button').map((button) => button.textContent)).toEqual(THREAD_ENTRIES);
});
