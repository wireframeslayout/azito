// @vitest-environment jsdom
// The browser tabs of the new screen: what closing lets go of, and which browsers are kept alive.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../../i18n';
import { callApi, callApiWithStatus } from '../../../../api/contractClient';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { threadTabsKey } from '../../../threads/threadTabsStorage';
import TabPanes from '../tabs/TabPanes';
import { TABS_KEY } from '../tabs/tabsStorage';
import { useNextTabs, type NextTabs } from '../tabs/useNextTabs';
import { setViewLive } from './liveViews';
import { useNextBrowserKeepalive } from './useNextBrowserKeepalive';

const mocks = vi.hoisted(() => ({ readOnly: false, connected: {} as Record<string, number>, servers: { servers: [] as { name: string; aliases?: string[] }[], serversLoaded: false } }));

vi.mock('../../../../api/contractClient', () => ({ callApi: vi.fn(async () => ({ ok: true })), callApiWithStatus: vi.fn() }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../threads/ThreadView', () => ({ default: () => null }));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => mocks.servers }));
vi.mock('../../../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setActiveTabId: () => {}, setWatchedThreadId: () => {} }) }));
vi.mock('../../../../hooks/useThreads', () => ({ useThreads: () => ({ threads: [] }) }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../../BrowserView', () => ({
  default: function View({ serverName, groupId, initialTabId, onActiveTabChange, onActiveTabMeta }: {
    serverName: string; groupId: string; initialTabId?: string;
    onActiveTabChange: (tabId: string) => void; onActiveTabMeta: (meta: { url: string | null; title: string | null }) => void;
  }) {
    useEffect(() => onActiveTabChange(initialTabId ?? 't1'), [initialTabId, onActiveTabChange]);
    // As the real one: nothing is known of the page before the hub lists it.
    useEffect(() => onActiveTabMeta({ url: null, title: null }), []);
    return (
      <>
        <p>view {serverName}/{groupId}</p>
        <button type="button" onClick={() => onActiveTabMeta({ url: 'http://x/', title: 'Docs' })}>titled {groupId}</button>
      </>
    );
  },
}));

/** A tab that opened its browser itself, unless `made` is false. */
const browser = (groupId: string, title: string | null = groupId, made = true) => ({
  id: `browser:local/${groupId}`, kind: 'browser', title, openerId: null, data: { serverName: 'local', groupId, ...(made ? { made } : {}) },
});
const threadEntry = (id: number) => ({ id: `thread:${id}`, kind: 'thread', title: `Thread ${id}`, openerId: null, data: { threadId: id } });
const save = (key: string, tabs: { id: string }[], activeId = tabs[0]?.id) => localStorage.setItem(key, JSON.stringify({ v: 1, tabs, activeId }));

let tabs: NextTabs;
function Screen({ covered = false }: { covered?: boolean }) {
  tabs = useNextTabs(covered);
  useNextBrowserKeepalive();
  return <TabPanes tabs={tabs} covered={covered} />;
}
const view = (covered?: boolean) => <HotkeyProvider><ConfirmProvider><Screen covered={covered} /></ConfirmProvider></HotkeyProvider>;
const mount = () => render(view());
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

const sent = (route: string) => vi.mocked(callApi).mock.calls.filter(([called]) => called === route).map(([, args]) => (args as { body: unknown }).body);
const closed = () => sent('POST /api/browser/close-group');
const kept = () => sent('POST /api/browser/keepalive');
const closeKey = (key: string) => act(async () => { tabs.close(key); });
const closeButton = (name: string) => screen.getByRole('button', { name: `Close ${name}` });

beforeEach(async () => {
  localStorage.clear();
  mocks.readOnly = false;
  mocks.servers = { servers: [], serversLoaded: false };
  vi.mocked(callApi).mockClear();
  // Every group is listed by the hub, with nobody connected unless a test says so.
  mocks.connected = {};
  vi.mocked(callApiWithStatus).mockReset().mockImplementation(async () => ({
    status: 200,
    body: { running: true, clientCount: 0, pages: ['g1', 'g2', 'g3'].map((group) => ({ id: `${group}/t1`, group, clientCount: mocks.connected[group] ?? 0, url: null })) },
  }) as never);
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  await i18n.changeLanguage('en');
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('closing a browser tab', () => {
  it('closes the browser on the server once, however often it is asked', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    await act(async () => { tabs.close('browser:local/g1'); tabs.close('browser:local/g1'); });
    expect(closed()).toEqual([{ server: 'local', group: 'g1' }]);
  });

  it('does not when the tab is only moved or the panes split', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    await act(async () => { tabs.move('browser:local/g1', 1); });
    await act(async () => { tabs.moveTo('browser:local/g1', 'right'); });
    expect(closed()).toEqual([]);
  });

  it('does not while the same browser has a tab inside an open thread, also one not drawn yet', async () => {
    save(TABS_KEY, [browser('g1'), threadEntry(7)]);
    save(threadTabsKey(7), [browser('g1')]);
    mount();
    await closeKey('browser:local/g1');
    expect(closed()).toEqual([]);
    expect(kept().at(-1)).toEqual({ server: 'local', groups: ['g1'] });
  });

  it('does not when the thread around it is closed: its tabs come back', async () => {
    save(TABS_KEY, [threadEntry(7)]);
    save(threadTabsKey(7), [browser('g1')]);
    mount();
    await closeKey('thread:7');
    expect(closed()).toEqual([]);
  });

  const asked = () => screen.queryByRole('alertdialog');

  it.each([
    ['an agent opened', 'agent-1', true, 'An agent is using this browser'],
    ['this tab did not open', 'g1', false, 'This tab did not open this browser'],
  ])('is asked first for a browser %s, the tab alone being the choice in front', async (_name, group, made, message) => {
    save(TABS_KEY, [browser(group, group, made)]);
    mount();
    await closeKey(`browser:local/${group}`);
    expect(asked()).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Close the tab only' })).toHaveFocus();
    await press('Close the tab only');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(closed()).toEqual([]);
  });

  it('closes the browser too when that is chosen, and nothing when the question is cancelled', async () => {
    save(TABS_KEY, [browser('g1', 'g1', false)]);
    mount();
    await closeKey('browser:local/g1');
    await press('Cancel');
    expect(screen.getByRole('tab', { name: 'g1' })).toBeInTheDocument();
    expect(closed()).toEqual([]);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
    await closeKey('browser:local/g1');
    await press('Close the browser too');
    expect(closed()).toEqual([{ server: 'local', group: 'g1' }]);
  });

  it('is asked first for a browser the current screen has a tab of', async () => {
    localStorage.setItem('workspace-tabs', JSON.stringify([{ id: 'browser:local/g1' }]));
    save(TABS_KEY, [browser('g1')]);
    mount();
    await closeKey('browser:local/g1');
    expect(asked()).toHaveTextContent('also open in the current screen');
    expect(closed()).toEqual([]);
  });

  it('closes its own browser without asking while this view is the only one connected', async () => {
    save(TABS_KEY, [browser('g1')]);
    mount();
    mocks.connected = { g1: 1 };
    setViewLive('browser:local/g1', true);
    await closeKey('browser:local/g1');
    expect(asked()).toBeNull();
    expect(closed()).toEqual([{ server: 'local', group: 'g1' }]);
    setViewLive('browser:local/g1', false);
  });

  it('is asked first for its own browser that another window is connected to', async () => {
    save(TABS_KEY, [browser('g1')]);
    mount();
    mocks.connected = { g1: 2 };
    setViewLive('browser:local/g1', true);
    await closeKey('browser:local/g1');
    expect(asked()).toHaveTextContent('Another window or device is connected');
    expect(closed()).toEqual([]);
    setViewLive('browser:local/g1', false);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('offline'))],
    ['lists no such browser (an agent server)', async () => ({ status: 200, body: { running: false, clientCount: 0, pages: [] } })],
  ])('is asked first when asking who is connected %s', async (_name, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(callApiWithStatus).mockImplementation(answer as never);
    save(TABS_KEY, [browser('g1')]);
    mount();
    await closeKey('browser:local/g1');
    expect(asked()).toHaveTextContent('could not be checked');
    expect(closed()).toEqual([]);
  });

  it('does not go on to the next browser with a second press on the same spot', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    const at = { detail: 1, clientX: 100, clientY: 10 };
    await act(async () => { fireEvent.click(closeButton('g1'), at); });
    await act(async () => { fireEvent.click(closeButton('g2'), at); });
    expect(closed()).toEqual([{ server: 'local', group: 'g1' }]);
  });

  it('does not go on to the next browser while Delete is held down', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    await act(async () => { fireEvent.keyDown(screen.getByRole('tab', { name: 'g1' }), { key: 'Delete' }); });
    await act(async () => { fireEvent.keyDown(screen.getByRole('tab', { name: 'g2' }), { key: 'Delete', repeat: true }); });
    expect(closed()).toEqual([{ server: 'local', group: 'g1' }]);
  });

  it('does not take a press that began on another tab that has since moved away', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    fireEvent.pointerDown(closeButton('g1'), { pointerId: 1 });
    await closeKey('browser:local/g1');
    vi.mocked(callApi).mockClear();
    await act(async () => { fireEvent.click(closeButton('g2'), { detail: 1 }); });
    expect(closed()).toEqual([]);
  });
});

describe('the browsers kept alive', () => {
  it('are all that have a tab, those inside threads not selected among them, each once', () => {
    save(TABS_KEY, [threadEntry(7), threadEntry(8), browser('g1')]);
    save(threadTabsKey(7), [browser('g2')]);
    save(threadTabsKey(8), [browser('g2'), browser('g3')]);
    mount();
    expect(kept()).toEqual([{ server: 'local', groups: ['g1', 'g2', 'g3'] }]);
  });

  it('are not sent again while they stay the same, and are sent on coming back to the page', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    await act(async () => { tabs.select('browser:local/g2'); });
    expect(kept()).toHaveLength(1);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(kept()).toHaveLength(2);
  });

  it('are none once the last tab is closed', async () => {
    vi.useFakeTimers();
    save(TABS_KEY, [browser('g1')]);
    mount();
    await closeKey('browser:local/g1');
    const before = kept().length;
    await act(async () => { vi.advanceTimersByTime(5 * 60_000); });
    expect(kept()).toHaveLength(before);
  });

  it('are asked for under the current name of a merged server', () => {
    mocks.servers = { servers: [{ name: 'local', aliases: ['old'] }], serversLoaded: true };
    save(TABS_KEY, [threadEntry(7)]);
    save(threadTabsKey(7), [{ id: 'browser:old/g1', kind: 'browser', title: null, openerId: null, data: { serverName: 'old', groupId: 'g1' } } as { id: string }]);
    mount();
    expect(kept().at(-1)).toEqual({ server: 'local', groups: ['g1'] });
  });

  it('are not asked for, nor connected to, by a `read` device', () => {
    mocks.readOnly = true;
    save(TABS_KEY, [browser('g1')]);
    mount();
    expect(callApi).not.toHaveBeenCalled();
    expect(screen.queryByText('view local/g1')).toBeNull();
  });
});

describe('a global page over the tabs', () => {
  it('takes the view down, and goes on keeping the browser alive', async () => {
    save(TABS_KEY, [browser('g1')]);
    const rendered = mount();
    await act(async () => {});
    expect(screen.getByText('view local/g1')).toBeInTheDocument();
    await act(async () => { rendered.rerender(view(true)); });
    expect(screen.queryByText('view local/g1')).toBeNull();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(kept().at(-1)).toEqual({ server: 'local', groups: ['g1'] });
    await act(async () => { rendered.rerender(view(false)); });
    expect(screen.getByText('view local/g1')).toBeInTheDocument();
  });
});

describe('a browser tab', () => {
  it('keeps the saved name until the page is known, then takes the title and remembers the page', async () => {
    save(TABS_KEY, [browser('g1', 'Saved')]);
    mount();
    await act(async () => {});
    expect(screen.getByRole('tab', { name: 'Saved' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'titled g1' })); });
    expect(screen.getByRole('tab', { name: 'Docs' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(TABS_KEY)!).tabs[0]).toMatchObject({ title: 'Docs', data: { groupId: 'g1', pageId: 't1' } });
  });
});
