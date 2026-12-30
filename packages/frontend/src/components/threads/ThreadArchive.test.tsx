// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import ThreadArchive from './ThreadArchive';
import { aThread, at } from './testThreads';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  open: vi.fn(),
  listeners: new Set<{ current: (id: number) => void }>(),
}));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: mocks.api }));
vi.mock('../../hooks/useNotificationChannel', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useNotificationChannel: ({ onThreadUpdated }: { onThreadUpdated: (id: number) => void }) => {
      const handler = useRef(onThreadUpdated);
      handler.current = onThreadUpdated;
      useEffect(() => {
        mocks.listeners.add(handler);
        return () => { mocks.listeners.delete(handler); };
      }, []);
    },
  };
});
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => [], RETRY_DELAYS_MS: [60_000] }));
vi.mock('../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'alpha' }] }) }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.open }));

/** What the hub holds as archived. */
let archived: ReturnType<typeof aThread>[] = [];
const one = (id: number, over: Parameters<typeof aThread>[1] = {}) => aThread(id, { archivedAt: at(id), ...over });
const reads = () => mocks.api.mock.calls.filter(([route]) => route === 'GET /api/threads').map(([, request]) => request.query);
const hub = async (route: string, request: { query?: { limit: string; offset: string }; params?: { id: string } }) => {
  if (route === 'GET /api/threads') {
    const { limit, offset } = request.query!;
    return { status: 200, body: { threads: archived.slice(Number(offset), Number(offset) + Number(limit)), total: archived.length } };
  }
  archived = archived.filter((thread) => thread.id !== Number(request.params!.id));
  return { status: 200, body: {} };
};
// By selector and by text in the long list: finding by role takes seconds over a hundred rows.
const titles = () => [...document.querySelectorAll('li')].map((row) => row.querySelector('.list-row button > div > div')?.textContent);
const announce = () => mocks.listeners.forEach((listener) => listener.current(1));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
const press = async (element: HTMLElement) => {
  await act(async () => { fireEvent.click(element); });
  await settle();
};
async function mount(isVisible = true) {
  const view = render(<ThreadArchive isVisible={isVisible} />);
  await settle();
  return view;
}

beforeEach(async () => {
  vi.useFakeTimers();
  archived = [];
  mocks.api.mockReset().mockImplementation(hub);
  mocks.open.mockClear();
  await i18n.changeLanguage('en');
});
afterEach(() => vi.useRealTimers());

it('shows the title, the project and the time, and opens a thread as it is', async () => {
  archived = [one(1), one(2, { projectId: null })];
  await mount();
  expect(reads()).toEqual([{ archived: 'true', limit: '50', offset: '0' }]);
  const [first, second] = screen.getAllByRole('listitem');
  expect(first).toHaveTextContent('alpha');
  expect(first).toHaveTextContent('2027');
  expect(second).toHaveTextContent('Cross-project');
  await press(within(first).getByText('thread 1'));
  expect(mocks.open).toHaveBeenCalledWith({ threadId: 1, title: 'thread 1' });
});

it('restores a thread, which leaves the list, and takes a second press for no failure', async () => {
  archived = [one(1), one(2)];
  await mount();
  const restore = within(screen.getAllByRole('listitem')[0]).getByRole('button', { name: 'Restore' });
  restore.focus();
  await act(async () => { fireEvent.click(restore); fireEvent.click(restore); });
  await settle();
  expect(mocks.api.mock.calls.filter(([route]) => String(route).endsWith('unarchive'))).toHaveLength(1);
  expect(titles()).toEqual(['thread 2']);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the row and says why when a thread cannot be restored', async () => {
  archived = [one(1)];
  await mount();
  mocks.api.mockImplementation(async (route: string, request: never) => (route === 'GET /api/threads'
    ? hub(route, request)
    : { status: 409, body: { error: 'parent', code: 'parent_archived' } }));
  await press(screen.getByRole('button', { name: 'Restore' }));
  expect(titles()).toEqual(['thread 1']);
  expect(screen.getByRole('alert')).toHaveTextContent('Restore the parent');
});

it('gives the focus to the row now in the place of the restored one, and back to the button that failed', async () => {
  archived = [one(1), one(2)];
  await mount();
  const button = () => within(screen.getAllByRole('listitem')[0]).getByRole('button', { name: 'Restore' });
  const restoreFirst = async () => {
    const pressed = button();
    pressed.focus();
    // What a browser does with a button that gets disabled.
    await act(async () => { fireEvent.click(pressed); pressed.blur(); });
    await settle();
  };
  await restoreFirst();
  expect(document.activeElement).toHaveTextContent('thread 2');
  mocks.api.mockImplementation(async (route: string, request: never) => (route === 'GET /api/threads'
    ? hub(route, request)
    : { status: 409, body: { error: 'parent', code: 'parent_archived' } }));
  await restoreFirst();
  expect(document.activeElement).toBe(button());
});

it('offers the parent, not restoring, for one archived with it', async () => {
  archived = [one(3, { parentId: 7, archivedWithParent: true })];
  await mount();
  expect(screen.getByText('Archived with its parent')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  await press(screen.getByRole('button', { name: 'Open parent' }));
  expect(mocks.open).toHaveBeenCalledWith({ threadId: 7, title: null });
});

it('reads more by pages, without a thread twice, and anew when the pages do not add up', async () => {
  archived = Array.from({ length: 120 }, (_, index) => one(index + 1));
  await mount();
  expect(titles()).toHaveLength(50);
  await press(screen.getByText('Show more'));
  expect(titles()).toHaveLength(100);
  expect(reads().at(-1)).toEqual({ archived: 'true', limit: '50', offset: '50' });
  // One restored elsewhere: the next page would skip a thread.
  archived = archived.filter((thread) => thread.id !== 10);
  await press(screen.getByText('Show more'));
  expect(reads().at(-1)).toEqual({ archived: 'true', limit: '150', offset: '0' });
  expect(titles()).toEqual(archived.map((thread) => thread.title));
  expect(screen.queryByText('Show more')).toBeNull();
});

it('reads nothing while it is not seen, and once when it is seen again', async () => {
  archived = [one(1)];
  const view = await mount();
  view.rerender(<ThreadArchive isVisible={false} />);
  await act(async () => { announce(); announce(); });
  await settle();
  expect(reads()).toHaveLength(1);
  view.rerender(<ThreadArchive isVisible />);
  await settle();
  expect(reads()).toHaveLength(2);
});

it('says there is none, and why it could not be read, with another try', async () => {
  mocks.api.mockRejectedValueOnce(new Error('offline'));
  await mount();
  expect(screen.getByText('offline')).toBeInTheDocument();
  await press(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.getByText('No archived threads')).toBeInTheDocument();
});
