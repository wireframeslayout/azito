import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { ConfirmProvider } from '../../hooks/useConfirm';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ActionsTab from '../actions/ActionsTab';
import { confirmation, FakeHub } from '../actions/testing';
import { GATHER_MS, useWaitingList, WaitingItemsProvider } from '../actions/useWaitingItems';
import TabPanes from '../frame/next/tabs/TabPanes';
import { TABS_KEY } from '../frame/next/tabs/tabsStorage';
import { useNextTabs } from '../frame/next/tabs/useNextTabs';
import { actionCounts, buildThreadTree } from './threadList';
import { aThread } from './testThreads';

const mocks = vi.hoisted(() => ({
  call: undefined as unknown as (route: string, input?: unknown) => Promise<{ status: number; body: unknown }>,
  notify: new Set<() => void>(),
  loading: false,
  /** The requests whose cards the conversation draws, and what is told when they change. */
  cards: [] as number[],
  redraw: new Set<() => void>(),
}));

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: (route: string, input?: unknown) => mocks.call(route, input) }));
vi.mock('../../hooks/useNotificationChannel', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useNotificationChannel: (handlers: { onWaitingItemsUpdated?: () => void }) => {
      const latest = useRef(handlers);
      latest.current = handlers;
      useEffect(() => {
        const listener = () => latest.current.onWaitingItemsUpdated?.();
        mocks.notify.add(listener);
        return () => { mocks.notify.delete(listener); };
      }, []);
    },
  };
});
vi.mock('../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => false }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setActiveTabId: () => {}, setWatchedThreadId: () => {} }) }));
vi.mock('../../hooks/useWorkspaceCatalog', () => {
  const value = { allProjects: [], allTasks: [], projectsLoaded: true, error: null };
  return { useWorkspaceCatalog: () => value };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => vi.fn() }));
vi.mock('../frame/next/useOpenActions', () => ({ useOpenActions: () => vi.fn() }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
vi.mock('../chat/ChatSessionView', async () => {
  const { useShownCardsReport } = await import('../chat/requests/shownCards');
  const { useSyncExternalStore } = await import('react');
  function Conversation() {
    useShownCardsReport(useSyncExternalStore((listener) => { mocks.redraw.add(listener); return () => { mocks.redraw.delete(listener); }; }, () => mocks.cards));
    return (
    <>
      <div className="transcript-scroll" data-loading={mocks.loading || undefined}>talk</div>
      <button type="button">allow</button>
      <textarea aria-label="message" />
    </>
    );
  }
  return { default: Conversation };
});

const detail = {
  id: 1, title: 'Thread one', projectId: 1, parentId: null, mainSessionId: 5, archivedAt: null, run: null, parent: null, subthreads: [],
  conversationList: [{ id: 5, number: 5, title: 'Talk', projectId: 1, activity: 'idle', archivedAt: null, updatedAt: '2026-01-01 00:00:00' }],
};
const sub = { id: 2, title: 'Sub', parent: { id: 1, title: 'Thread one' } };

let hub: FakeHub;
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const notify = async () => {
  act(() => { mocks.notify.forEach((listener) => listener()); });
  await wait(GATHER_MS);
};
const click = async (element: Element) => {
  await act(async () => { fireEvent.click(element); });
  await settle();
};

let counted: number[] = [];
function Counts() {
  const list = useWaitingList();
  counted = (actionCounts(buildThreadTree([aThread(1), aThread(2, { parentId: 1 })], []), list?.items ?? []).get(1) ?? []).map((entry) => entry.count);
  return null;
}
function Screen() {
  return <TabPanes tabs={useNextTabs(false)} />;
}
async function mount({ screenList = false } = {}) {
  localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, activeId: 'thread:1', tabs: [{ id: 'thread:1', kind: 'thread', title: 'Thread one', openerId: null, data: { threadId: 1 } }] }));
  const view = render(
    <MemoryRouter>
      <HotkeyProvider>
        <ConfirmProvider>
          <WaitingItemsProvider enabled>
            <Screen />
            <Counts />
            {screenList && <div data-testid="screen-list"><ActionsTab threadId={1} isVisible /></div>}
          </WaitingItemsProvider>
        </ConfirmProvider>
      </HotkeyProvider>
    </MemoryRouter>,
  );
  await settle();
  // The conversation is drawn after the thread is read: looked again a moment later.
  await wait(600);
  return view;
}

/** A tab of a row of tabs, not one of the switch of the actions screen. */
const tab = (name: RegExp) => screen.queryAllByRole('tab', { name }).find((element) => element.classList.contains('next-tab-select')) ?? null;
const panel = () => document.querySelector<HTMLElement>('[role="tabpanel"][id*="thread-actions"][id$="confirm"]')!;

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  mocks.notify.clear();
  mocks.loading = false;
  mocks.cards = [];
  mocks.redraw.clear();
  hub = new FakeHub();
  hub.items = [
    confirmation(1),
    confirmation(2, { threadId: 2, thread: sub }),
    confirmation(3, { kind: 'todo', choices: [] }),
    confirmation(4, { threadId: 9, thread: { id: 9, title: 'Elsewhere', parent: null } }),
  ];
  mocks.call = (route, input) => (route === 'GET /api/threads/:id'
    ? Promise.resolve({ status: 200, body: detail })
    : hub.call(route, input as never));
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 } as DOMRect);
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('what waits in a thread, beside its conversations', () => {
  it('is put there with its number, without taking the focus, and the numbers agree', async () => {
    // Held for something no longer listed: it is of no thread, and adds to no number.
    hub.held = [{ id: 'h1', source: 'action', itemId: '99', rev: '1', state: 'returned', title: 'Orphan answer', answer: { action: 'choose', optionId: 'yes' }, reasonCode: 'not_open', reason: null, remainingMs: 0, createdAt: '2026-01-01T00:00:00Z' } as never];
    await mount({ screenList: true });
    expect(tab(/^Confirm 2/)).toHaveAttribute('aria-selected', 'true');
    expect(tab(/^To-do 1/)).toHaveAttribute('aria-selected', 'false');
    expect(document.activeElement).toBe(document.body);
    expect(counted).toEqual([2, 1]);
    const screenList = within(screen.getByTestId('screen-list'));
    expect(screenList.getByRole('tab', { name: 'Confirm 2' })).toBeInTheDocument();
    expect(screenList.getByRole('tab', { name: 'To-do 1' })).toBeInTheDocument();
    expect(within(panel()).queryByText('Orphan answer')).toBeNull();
  });

  it('waits until the conversation is read and the person has stopped typing', async () => {
    hub.items = [];
    mocks.loading = true;
    await mount();
    hub.items = [confirmation(1)];
    await notify();
    await wait(2000);
    expect(tab(/^Confirm/)).toBeNull();
    const field = screen.getByLabelText('message');
    fireEvent.change(field, { target: { value: 'half' } });
    field.focus();
    mocks.loading = false;
    document.querySelector<HTMLElement>('.transcript-scroll')!.removeAttribute('data-loading');
    await wait(2000);
    expect(tab(/^Confirm/)).toBeNull();
    act(() => { field.blur(); });
    await wait(600);
    expect(tab(/^Confirm 1/)).toBeInTheDocument();
  });

  it('stays closed once closed, until something new waits, and changes its number without a reload', async () => {
    await mount();
    await click(screen.getByRole('button', { name: /^Close Confirm/ }));
    await notify();
    expect(tab(/^Confirm/)).toBeNull();
    hub.items = [...hub.items, confirmation(6)];
    await notify();
    expect(tab(/^Confirm 3/)).toBeInTheDocument();
    hub.items = hub.items.filter((item) => item.kind === 'todo');
    await notify();
    expect(tab(/^Confirm 0/)).toBeInTheDocument();
    await click(tab(/^Confirm 0/)!);
    expect(within(panel()).getByText('Nothing to decide right now')).toBeInTheDocument();
  });

  it('is one state with the actions screen: chosen, sent and taken back once', async () => {
    await mount({ screenList: true });
    const screenList = within(screen.getByTestId('screen-list'));
    await click(within(panel()).getByRole('button', { name: /Yes 1$/ }));
    expect(screenList.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'true');
    await click(screenList.getByRole('button', { name: 'Send 1' }));
    expect(hub.posts).toHaveLength(1);
    expect(within(panel()).getByRole('button', { name: 'Undo 1' })).toBeInTheDocument();
    await wait(1000);
    await click(within(panel()).getByRole('button', { name: 'Undo 1' }));
    expect(hub.cancels).toHaveLength(1);
    expect(screenList.queryByRole('button', { name: /^Undo/ })).toBeNull();
    expect(hub.posts).toHaveLength(1);
  });

  it('only adds to the row of tabs on a phone, which turned on its side shows no second pane', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    await mount();
    expect(tab(/^Confirm 2/)).toHaveAttribute('aria-selected', 'false');
    expect(JSON.parse(localStorage.getItem('azito.frame.next.thread.1')!).layout.root.type).toBe('pane');
  });

  it('sends fifty confirmations from beside the conversation, one request each', async () => {
    hub.items = Array.from({ length: 50 }, (_, index) => confirmation(index + 1));
    await mount();
    await click(within(panel()).getByRole('button', { name: /^Choose the rest/ }));
    await click(within(panel()).getByRole('button', { name: 'Send 50' }));
    await wait(1000);
    expect(new Set(hub.posts.map((post) => post.itemId)).size).toBe(50);
    expect(hub.posts).toHaveLength(50);
  // Fifty rows drawn and sent take seconds in jsdom when the machine is busy.
  }, 30_000);
});

describe('when a pane is made for what waits', () => {
  const waitingAfterStart = async (...items: ReturnType<typeof confirmation>[]) => {
    hub.items = [];
    const view = await mount();
    hub.items = items;
    await notify();
    await wait(2000);
    return view;
  };

  it('is offered again in another window of the browser, and stays closed over a reload of the same one', async () => {
    const first = await mount();
    await click(screen.getByRole('button', { name: /^Close Confirm/ }));
    first.unmount();
    const reloaded = await mount();
    expect(tab(/^Confirm/)).toBeNull();
    reloaded.unmount();
    // Another window has a storage of its own for the session, and had its tabs before this one offered any.
    sessionStorage.clear();
    localStorage.removeItem('azito.frame.next.thread.1');
    await mount();
    expect(tab(/^Confirm 2/)).toBeInTheDocument();
  });

  it('is offered again for what waits a second time after others left one after another', async () => {
    await mount();
    await click(screen.getByRole('button', { name: /^Close Confirm/ }));
    const [first, second, todo] = hub.items;
    hub.items = [second, todo];
    await notify();
    hub.items = [todo];
    await notify();
    hub.items = [second, todo];
    await notify();
    await wait(600);
    expect(first.itemId).toBe('1');
    expect(tab(/^Confirm 1/)).toBeInTheDocument();
  });

  const request = (id: number) => confirmation(id, { source: 'session_request', sessionId: 5 });
  const draw = (ids: number[]) => act(async () => {
    mocks.cards = ids;
    mocks.redraw.forEach((listener) => listener());
  });

  it('is not made for a request whose card is drawn, and is as soon as the card goes', async () => {
    await mount();
    await click(screen.getByRole('button', { name: /^Close Confirm/ }));
    await draw([7]);
    hub.items = [...hub.items, request(7)];
    await notify();
    await wait(3000);
    expect(tab(/^Confirm/)).toBeNull();
    expect(counted).toEqual([3, 1]);
    // An earlier record is read: the card is not drawn there.
    await draw([]);
    expect(tab(/^Confirm 3/)).toBeInTheDocument();
  });

  it('gives a card that comes after the list the time to be drawn', async () => {
    hub.items = [];
    await mount();
    hub.items = [request(7)];
    await notify();
    await wait(1000);
    await draw([7]);
    await wait(3000);
    expect(tab(/^Confirm/)).toBeNull();
  });

  it('waits while something in the conversation is being pressed, or has the focus', async () => {
    hub.items = [];
    await mount();
    const button = screen.getByRole('button', { name: 'allow' });
    fireEvent.pointerDown(button);
    hub.items = [confirmation(1)];
    await notify();
    await wait(2000);
    expect(tab(/^Confirm/)).toBeNull();
    button.focus();
    fireEvent.pointerUp(button);
    fireEvent.click(button);
    await wait(2000);
    expect(tab(/^Confirm/)).toBeNull();
    act(() => { button.blur(); });
    await wait(600);
    expect(tab(/^Confirm 1/)).toBeInTheDocument();
  });

  it('waits while a small window is open', async () => {
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    await waitingAfterStart(confirmation(1));
    expect(tab(/^Confirm/)).toBeNull();
    dialog.remove();
    await wait(600);
    expect(tab(/^Confirm 1/)).toBeInTheDocument();
  });
});

describe('what is looked at, not whose it is', () => {
  const arrives = async (...items: ReturnType<typeof confirmation>[]) => {
    hub.items = items;
    await notify();
    await wait(3000);
  };

  it('puts a request of the conversation whose card is not drawn, as while an earlier record is read', async () => {
    hub.items = [];
    await mount();
    await arrives(confirmation(7, { source: 'session_request', sessionId: 5 }));
    expect(tab(/^Confirm 1/)).toBeInTheDocument();
  });

  it('is not held by an empty field that has the focus, and waits a second after it was typed in', async () => {
    hub.items = [];
    await mount();
    const field = screen.getByLabelText('message');
    field.focus();
    fireEvent.keyDown(field, { key: 'a' });
    hub.items = [confirmation(1)];
    await notify();
    await wait(400);
    expect(tab(/^Confirm/)).toBeNull();
    await wait(1200);
    expect(tab(/^Confirm 1/)).toBeInTheDocument();
  });
});
