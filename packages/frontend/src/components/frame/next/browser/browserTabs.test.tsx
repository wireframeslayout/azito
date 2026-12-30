// @vitest-environment jsdom
// The browser tabs of the new screen: what closing lets go of, and which browsers are kept alive.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../../i18n';
import { callApi } from '../../../../api/contractClient';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { threadTabsKey } from '../../../threads/threadTabsStorage';
import TabPanes from '../tabs/TabPanes';
import { TABS_KEY } from '../tabs/tabsStorage';
import { useNextTabs, type NextTabs } from '../tabs/useNextTabs';
import { useNextBrowserKeepalive } from './useNextBrowserKeepalive';

const mocks = vi.hoisted(() => ({ readOnly: false, toast: vi.fn(), servers: { servers: [] as { name: string; aliases?: string[] }[], serversLoaded: false } }));

vi.mock('../../../../api/contractClient', () => ({ callApi: vi.fn(async () => ({ ok: true })), callApiWithStatus: vi.fn() }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../threads/ThreadView', () => ({ default: () => null }));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => mocks.servers }));
vi.mock('../../../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setActiveTabId: () => {}, setWatchedThreadId: () => {} }) }));
vi.mock('../../../../hooks/useThreads', () => ({ useThreads: () => ({ threads: [] }) }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => {
  const value = { allProjects: [], allTasks: [], projectsLoaded: true, error: null };
  return { useWorkspaceCatalog: () => value };
});
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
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

const browser = (groupId: string, title: string | null = groupId) => ({ id: `browser:local/${groupId}`, kind: 'browser', title, openerId: null, data: { serverName: 'local', groupId } });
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
  mocks.toast.mockClear();
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  await i18n.changeLanguage('en');
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

/** The groups of the keepalive sent on coming back to the page: what is being kept alive now. */
const keptNow = async () => {
  const before = kept().length;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  return kept().slice(before).flatMap((body) => (body as { groups: string[] }).groups);
};
const asked = () => screen.queryByRole('alertdialog');
const menu = async (tab: string) => {
  await act(async () => { fireEvent.contextMenu(screen.getByRole('tab', { name: tab })); });
};
const chooseEnd = () => act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Close the browser too' })); });

describe('closing a browser tab', () => {
  it('closes the tab alone, without asking, and stops keeping the browser alive', async () => {
    localStorage.setItem('workspace-tabs', JSON.stringify([{ id: 'browser:local/g1' }]));
    save(TABS_KEY, [browser('g1'), browser('agent-1'), browser('g3')]);
    mount();
    await closeKey('browser:local/g1');
    await act(async () => { fireEvent.click(closeButton('agent-1')); });
    expect(asked()).toBeNull();
    expect(screen.queryByRole('tab', { name: 'agent-1' })).toBeNull();
    expect(closed()).toEqual([]);
    expect(await keptNow()).toEqual(['g3']);
  });

  it('closes nothing on the server with Delete, nor with the thread around it', async () => {
    save(TABS_KEY, [browser('g1'), threadEntry(7)]);
    save(threadTabsKey(7), [browser('g2')]);
    mount();
    await act(async () => { fireEvent.keyDown(screen.getByRole('tab', { name: 'g1' }), { key: 'Delete' }); });
    await closeKey('thread:7');
    expect(closed()).toEqual([]);
  });

  it('does not take a press that began on another tab that has since moved away', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    fireEvent.pointerDown(closeButton('g1'), { pointerId: 1 });
    await closeKey('browser:local/g1');
    await act(async () => { fireEvent.click(closeButton('g2'), { detail: 1 }); });
    expect(screen.getByRole('tab', { name: 'g2' })).toBeInTheDocument();
  });
});

describe('"Close the browser too" in the tab\'s menu', () => {
  it('asks, then closes the tab and the browser once', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    await menu('g1');
    await chooseEnd();
    expect(asked()).toHaveTextContent('If another screen or an agent is using it');
    expect(closed()).toEqual([]);
    const confirm = screen.getByRole('button', { name: 'Close' });
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
    expect(closed()).toEqual([{ server: 'local', group: 'g1' }]);
    expect(screen.queryByRole('tab', { name: 'g1' })).toBeNull();
  });

  it('does nothing when the question is cancelled', async () => {
    save(TABS_KEY, [browser('g1')]);
    mount();
    await menu('g1');
    await chooseEnd();
    await press('Cancel');
    expect(screen.getByRole('tab', { name: 'g1' })).toBeInTheDocument();
    expect(closed()).toEqual([]);
  });

  it('closes the browser that was pressed although the tabs changed while the question stood', async () => {
    save(TABS_KEY, [browser('g1'), browser('g2')]);
    mount();
    await menu('g1');
    await chooseEnd();
    // Gone and opened again, another one in front.
    await act(async () => { tabs.open('browser', { serverName: 'local', groupId: 'g3' }, 'g3'); });
    await press('Close');
    expect(closed()).toEqual([{ server: 'local', group: 'g1' }]);
    expect(screen.getByRole('tab', { name: 'g2' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'g3' })).toBeInTheDocument();
  });

  it('says so when the browser could not be closed', async () => {
    save(TABS_KEY, [browser('g1')]);
    mount();
    vi.mocked(callApi).mockImplementation(async (route) => (route === 'POST /api/browser/close-group' ? { error: 'agent_close_group_failed' } : { ok: true }) as never);
    await menu('g1');
    await chooseEnd();
    await press('Close');
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('agent_close_group_failed'), { error: true });
    vi.mocked(callApi).mockImplementation(async () => ({ ok: true }) as never);
  });

  it('is not offered for a tab of another kind', async () => {
    save(TABS_KEY, [threadEntry(7)]);
    mount();
    await menu('Thread 7');
    expect(screen.queryByRole('menuitem', { name: 'Close the browser too' })).toBeNull();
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
