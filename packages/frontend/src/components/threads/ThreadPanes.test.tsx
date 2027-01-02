import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { ConfirmProvider } from '../../hooks/useConfirm';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import type { NotificationHandlers } from '../../hooks/useNotificationChannel';
import TabPanes from '../frame/next/tabs/TabPanes';
import { TABS_KEY } from '../frame/next/tabs/tabsStorage';
import { useNextTabs, type NextTabs } from '../frame/next/tabs/useNextTabs';
import { getUnsavedWork } from '../frame/unsavedWork';
import { RELOAD_DELAY_MS } from './useThreadDetail';
import { threadTabsKey } from './threadTabsStorage';

const mocks = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  setActiveTabId: vi.fn(),
  setWatchedThreadId: vi.fn(),
  seen: new Map<number, boolean>(),
  gone: false,
}));

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: ({ onConnected }: NotificationHandlers) => { if (onConnected) mocks.listeners.add(onConnected); },
}));
vi.mock('../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => false }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setActiveTabId: mocks.setActiveTabId, setWatchedThreadId: mocks.setWatchedThreadId }) }));
vi.mock('../../hooks/useWorkspaceCatalog', () => {
  const value = { allProjects: [], allTasks: [], projectsLoaded: true, error: null };
  return { useWorkspaceCatalog: () => value };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => vi.fn() }));
vi.mock('../frame/next/useOpenActions', () => ({ useOpenActions: () => vi.fn() }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
vi.mock('../chat/ChatSessionView', () => ({
  default: ({ sessionId, isVisible }: { sessionId: number; isVisible: boolean }) => {
    mocks.seen.set(sessionId, isVisible);
    return <p>conversation {sessionId}</p>;
  },
}));
vi.mock('../chat/ChatTab', () => ({ default: ({ sessionId }: { sessionId: number }) => <p>chat tab {sessionId}</p> }));
vi.mock('../StorageFilePreview', () => ({
  default: function Editor({ originalName, onDirtyChange }: { originalName: string; onDirtyChange: (dirty: boolean) => void }) {
    const [value, setValue] = useState('');
    return <input aria-label={`edit ${originalName}`} value={value} onChange={(e) => { setValue(e.target.value); onDirtyChange(e.target.value !== ''); }} />;
  },
}));

const detail = (id: number) => ({
  id, title: `Thread ${id}`, projectId: 1, parentId: null, mainSessionId: id, archivedAt: null, run: null,
  parent: null, subthreads: [],
  conversationList: [{ id, number: id, title: `Talk ${id}`, projectId: 1, activity: 'idle', archivedAt: null, updatedAt: '2026-01-01 00:00:00' }],
});
const file = (name: string) => ({ id: `storage-file:1:${name}`, kind: 'storage-file', title: name, openerId: null, data: { projectId: 1, filename: name, originalName: name } });
const threadEntry = (id: number) => ({ id: `thread:${id}`, kind: 'thread', title: `Thread ${id}`, openerId: null, data: { threadId: id } });

let screenTabs: NextTabs;
function Screen({ covered = false }: { covered?: boolean }) {
  screenTabs = useNextTabs(covered);
  return <TabPanes tabs={screenTabs} />;
}
const view = (covered?: boolean) => <MemoryRouter><HotkeyProvider><ConfirmProvider><Screen covered={covered} /></ConfirmProvider></HotkeyProvider></MemoryRouter>;

/** Threads 1 and 2 on the screen, the first with a file beside its conversations. */
async function mount(inner: unknown[] = [file('a.md')]) {
  localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, activeId: 'thread:1', tabs: [threadEntry(1), threadEntry(2)] }));
  if (inner.length > 0) localStorage.setItem(threadTabsKey(1), JSON.stringify({ v: 1, activeId: null, tabs: inner }));
  const rendered = render(view());
  await act(async () => {});
  return rendered;
}

const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const input = () => document.querySelector<HTMLInputElement>('input[aria-label="edit a.md"]')!;
const menu = async (name: string, item: string) => {
  await act(async () => { fireEvent.keyDown(tab(name), { key: 'F10', shiftKey: true }); });
  await click(screen.getByRole('menuitem', { name: item }));
};
const edit = async () => {
  await click(tab('a.md'));
  fireEvent.change(input(), { target: { value: 'half' } });
  await act(async () => {});
};

beforeEach(async () => {
  localStorage.clear();
  mocks.seen.clear();
  mocks.listeners.clear();
  mocks.gone = false;
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 } as DOMRect);
  vi.mocked(callApiWithStatus).mockImplementation(async (_route, request) => (mocks.gone
    ? { status: 404, body: { error: 'gone', code: 'thread_not_found' } }
    : { status: 200, body: detail(Number((request as { params: { id: string } }).params.id)) }));
  await i18n.changeLanguage('en');
});

describe('the tabs inside a thread', () => {
  it('have a row also for the conversations alone, "+" following the tab and nothing to split', async () => {
    await mount([]);
    expect(screen.getAllByRole('tablist')).toHaveLength(2);
    const row = tab('Chat').closest<HTMLElement>('.next-tabbar')!;
    expect(tab('Chat').closest('[role="tablist"]')!.nextElementSibling).toBe(within(row).getByRole('button', { name: 'Add a tab' }));
    expect(within(row).queryByRole('button', { name: /^Split/ })).toBeNull();
    expect(screen.getByText('conversation 1')).toBeInTheDocument();
  });

  it('keep the buttons that split at the end of the row, after the place of the conversation\'s', async () => {
    await mount();
    const row = tab('Chat').closest<HTMLElement>('.next-tabbar')!;
    const end = row.querySelector('.next-tabbar-actions')!;
    expect(end.firstElementChild).toHaveClass('thread-row-buttons');
    expect([...end.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Split right', 'Split down']);
  });

  it('give a conversation opened to the right a place in the row of its own pane', async () => {
    await mount([]);
    await click(screen.getByRole('button', { name: 'Thread menu' }));
    await click(screen.getByRole('menuitem', { name: 'Open to the right' }));
    const rows = [...document.querySelectorAll('.thread-row-buttons')].map((place) => place.closest<HTMLElement>('.next-tabbar')!);
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByRole('tab', { name: 'Talk 1' })).toBeInTheDocument();
  });

  it('put the place of the conversation\'s buttons in the row of the pane that has it', async () => {
    await mount();
    await menu('a.md', 'Split right');
    const places = document.querySelectorAll('.thread-row-buttons');
    expect(places).toHaveLength(1);
    expect(within(places[0].closest<HTMLElement>('.next-tabbar')!).getByRole('tab', { name: 'Chat' })).toBeInTheDocument();
  });

  it('open a conversation to the right from the heading\'s menu, with the conversations not closable', async () => {
    await mount([]);
    await click(screen.getByRole('button', { name: 'Thread menu' }));
    await click(screen.getByRole('menuitem', { name: 'Open to the right' }));
    expect(tab('Chat')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close Chat' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close Talk 1' })).toBeInTheDocument();
    expect(screen.getByText('chat tab 1')).toBeInTheDocument();
  });

  it('keep what was written through a split, a move and a visit to another thread, and mark the thread as unsaved', async () => {
    await mount();
    await edit();
    const field = input();
    expect(within(tab('Thread 1')).getByText('Unsaved')).toBeInTheDocument();
    expect(getUnsavedWork()).toEqual(['a.md']);
    await menu('a.md', 'Split down');
    await menu('a.md', 'Move up');
    await menu('a.md', 'Split right');
    await click(tab('Thread 2'));
    await click(tab('Thread 1'));
    expect(input()).toBe(field);
    expect(field).toHaveValue('half');
  });

  it('names what is unsaved inside before the thread is closed, and remembers the tabs after', async () => {
    await mount();
    await edit();
    await click(screen.getByRole('button', { name: 'Close Thread 1' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('a.md');
    await click(screen.getByRole('button', { name: 'Cancel' }));
    expect(input()).toHaveValue('half');
    await click(screen.getByRole('button', { name: 'Close Thread 1' }));
    await click(screen.getByRole('button', { name: i18n.t('workspace:tab.closeDirtyConfirm') }));
    expect(getUnsavedWork()).toEqual([]);
    expect(JSON.parse(localStorage.getItem(threadTabsKey(1))!).tabs.map((t: { id: string }) => t.id)).toContain('storage-file:1:a.md');
  });

  it('are told that they are not seen while their thread is behind', async () => {
    await mount([]);
    expect(mocks.seen.get(1)).toBe(true);
    await click(tab('Thread 2'));
    expect(mocks.seen.get(1)).toBe(false);
  });

  it('count the tab of the pane last touched as watched, not the conversation behind it', async () => {
    await mount();
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('chat:1');
    await click(tab('a.md'));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('storage-file:1:a.md');
    await click(tab('Chat'));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('chat:1');
  });

  it('are kept, under a notice, when the thread is found to be gone', async () => {
    vi.useFakeTimers();
    try {
      await mount();
      await edit();
      mocks.gone = true;
      await act(async () => {
        mocks.listeners.forEach((connected) => connected());
        await vi.advanceTimersByTimeAsync(RELOAD_DELAY_MS);
      });
      expect(screen.getByText(i18n.t('workspace:thread.gone'))).toBeInTheDocument();
      expect(input()).toHaveValue('half');
    } finally {
      vi.useRealTimers();
    }
  });

  it('watch the whole thread whichever pane is touched, and nothing while a global page covers them', async () => {
    const rendered = await mount();
    await click(tab('a.md'));
    await menu('a.md', 'Split right');
    expect(mocks.setWatchedThreadId).toHaveBeenLastCalledWith(1);
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('storage-file:1:a.md');
    await act(async () => { rendered.rerender(view(true)); });
    expect(mocks.setWatchedThreadId).toHaveBeenLastCalledWith(null);
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(null);
  });

  it('are not taken away when another tab is put in the place of their thread', async () => {
    await mount();
    await edit();
    const field = input();
    await act(async () => { screenTabs.replace('thread:1', 'thread', { threadId: 3 }, 'Thread 3'); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(tab('Thread 1')).toBeInTheDocument();
    expect(tab('Thread 3')).toHaveAttribute('aria-selected', 'true');
    expect(input()).toBe(field);
    expect(field).toHaveValue('half');
  });

  it('are not taken away when a tab with an edit would be replaced', async () => {
    await mount([]);
    await act(async () => { screenTabs.open('storage-file', { projectId: 1, filename: 'a.md', originalName: 'a.md' }); });
    fireEvent.change(input(), { target: { value: 'half' } });
    await act(async () => {});
    await act(async () => { screenTabs.replace('storage-file:1:a.md', 'thread', { threadId: 3 }, 'Thread 3'); });
    expect(input()).toHaveValue('half');
    expect(tab('a.md')).toBeInTheDocument();
    expect(tab('Thread 3')).toBeInTheDocument();
  });
});
