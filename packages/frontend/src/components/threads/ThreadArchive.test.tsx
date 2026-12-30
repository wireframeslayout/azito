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

const rowAt = (index: number) => screen.getAllByRole('listitem')[index];
const action = (index: number) => within(rowAt(index)).getByRole('button', { name: /Restore|Open parent|No longer listed/ });
const body = (index: number) => rowAt(index).querySelector<HTMLButtonElement>('.list-row-main')!;
const restores = () => mocks.api.mock.calls.filter(([route]) => String(route).endsWith('unarchive')).map(([, request]) => request.params.id);
const unpressable = (element: HTMLElement) => element.getAttribute('aria-disabled') === 'true';
/** A press of a finger or a button: down first, then the click, on whatever is there by then. */
const tap = async (down: Element, click: Element = down, between?: () => Promise<void>) => {
  fireEvent.pointerDown(down, { pointerType: 'touch', pointerId: 1, isPrimary: true });
  await between?.();
  fireEvent.pointerUp(down, { pointerType: 'touch', pointerId: 1 });
  await act(async () => { fireEvent.click(click); });
};
/** What a browser does with a focused button that gets disabled; jsdom leaves it there, and ignores `blur()` on it. */
const dropFocusIfDisabled = () => {
  if (!(document.activeElement as HTMLButtonElement).disabled) return;
  const elsewhere = document.body.appendChild(document.createElement('input'));
  elsewhere.focus();
  elsewhere.remove();
};
const change = async (next: typeof archived) => {
  archived = next;
  await act(async () => { announce(); });
  await settle();
};
/** jsdom has no `PointerEvent`: the pointer type is put on the event React reads enter and leave from. */
const mouse = (type: 'pointerover' | 'pointerout', on: Element) => act(async () => {
  fireEvent(on, Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType: 'mouse' }));
});

it('restores only the pressed thread when pressed twice, and keeps its row as restored', async () => {
  archived = [one(1), one(2)];
  await mount();
  await tap(action(0));
  await settle();
  expect(titles()).toEqual(['thread 1', 'thread 2']);
  expect(action(0)).toBeInTheDocument();
  await tap(rowAt(0).querySelectorAll('button')[1]);
  await settle();
  expect(restores()).toEqual(['1']);
  expect(rowAt(0)).toHaveTextContent('Restored');
  expect(unpressable(body(0))).toBe(true);
  await tap(body(0));
  expect(mocks.open).not.toHaveBeenCalled();
});

it.each([['grows', () => [one(9), one(1), one(2), one(3)]], ['shrinks', () => [one(2), one(3)]]])(
  'acts on the pressed row when the list %s and the click lands on another',
  async (_name, next) => {
    archived = [one(1), one(2), one(3)];
    await mount();
    await tap(body(1), body(2), () => change(next()));
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(mocks.open.mock.calls[0][0]).toMatchObject({ threadId: 2 });
    await tap(within(rowAt(1)).getByRole('button', { name: 'Restore' }), within(rowAt(2)).getByRole('button', { name: 'Restore' }));
    await settle();
    expect(restores()).toEqual(['2']);
  },
);

it('keeps the focus on the restored row for Enter pressed again, and moves it on once the list has rested', async () => {
  archived = [one(1), one(2)];
  await mount();
  const pressed = action(0);
  pressed.focus();
  const enter = async () => {
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
      fireEvent.click(document.activeElement!);
    });
    dropFocusIfDisabled();
    await settle();
  };
  await enter();
  await enter();
  expect(document.activeElement).toBe(pressed);
  expect(restores()).toEqual(['1']);
  expect(mocks.open).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  expect(titles()).toEqual(['thread 2']);
  expect(document.activeElement).toBe(body(0));
});

it('closes up as soon as the mouse leaves', async () => {
  archived = [one(1), one(2)];
  await mount();
  const list = document.querySelector('.thread-archive-list')!;
  await mouse('pointerover', list);
  await tap(action(0));
  await settle();
  expect(titles()).toEqual(['thread 1', 'thread 2']);
  await mouse('pointerout', list);
  expect(titles()).toEqual(['thread 2']);
});

it('is held by a mouse that only moves over it, without having been seen to enter', async () => {
  archived = [one(1), one(2)];
  await mount();
  const list = document.querySelector('.thread-archive-list')!;
  await act(async () => {
    fireEvent(list, Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType: 'mouse' }));
  });
  // Restored elsewhere: nothing was pressed here, so only the mouse holds the list.
  await change([one(2)]);
  expect(titles()).toEqual(['thread 1', 'thread 2']);
});

it('leaves the focus on the button when no answer says whether it was restored', async () => {
  archived = [one(1)];
  await mount();
  let drop = () => {};
  const dropped = new Promise<never>((_, reject) => { drop = () => reject(new Error('offline')); });
  mocks.api.mockImplementation((route: string, request: never) => (route === 'GET /api/threads' ? hub(route, request) : dropped));
  const pressed = action(0);
  pressed.focus();
  await act(async () => { fireEvent.click(pressed); });
  dropFocusIfDisabled();
  await act(async () => { drop(); });
  await settle();
  expect(screen.getByText(/No answer came back|not finished/i)).toBeInTheDocument();
  expect(document.activeElement).toBe(pressed);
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

it('asks for nothing further when the pages do not add up while it is not seen', async () => {
  archived = Array.from({ length: 80 }, (_, index) => one(index + 1));
  const view = await mount();
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  mocks.api.mockImplementation(async (route: string, request: never) => { await gate; return hub(route, request); });
  await act(async () => { fireEvent.click(screen.getByText('Show more')); });
  view.rerender(<ThreadArchive isVisible={false} />);
  // One restored elsewhere: the pages do not add up.
  archived = archived.slice(1);
  await act(async () => { release(); });
  await settle();
  expect(reads()).toHaveLength(2);
  view.rerender(<ThreadArchive isVisible />);
  await settle();
  expect(titles()).toEqual(archived.map((thread) => thread.title));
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
