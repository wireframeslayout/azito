import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../i18n';
import i18n from 'i18next';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { useWorkspaceTargets, WorkspaceTargetsProvider } from '../../../hooks/useWorkspaceTargets';
import { FrameProvider } from '../FrameProvider';
import FrameHost from '../FrameHost';
// Loaded up front: the lazy screen would otherwise take longer than a query waits for.
import './NextFrame';

const mocks = vi.hoisted(() => ({
  theme: vi.fn(),
  broken: false,
  chats: [] as { id: number; taskId: number | null }[],
  toast: vi.fn(),
  readSession: vi.fn(async (_id: string): Promise<{ status: number; body: unknown }> => ({ status: 404, body: {} })),
  /** The conversations every thread lists. */
  listed: [] as number[],
  sessions: undefined as unknown[] | undefined,
  readOnly: false,
  listSessions: vi.fn(),
}));

import { GIVE_UP_MS } from './useTabRequests';

vi.mock('../../ProjectSidebar', () => ({ default: () => null }));
vi.mock('../../TerminalBackdrop', () => ({ default: () => null }));
// The sidebar stands beside this screen and has its own tests.
vi.mock('./sidebar/NextSidebarRoot', () => ({ default: () => null }));
vi.mock('../../../pages/Workspace', () => ({ default: () => <div>current-body</div> }));
vi.mock('../../global/GlobalPageShell', () => ({ default: () => null }));
vi.mock('../../../hooks/useServerStatuses', () => ({
  useServerStatuses: () => ({ servers: [{ name: 'local', defaultMux: 'misao' }], serversLoaded: true, refresh: async () => [] }),
}));
vi.mock('../../../lib/fetchServerSessions', () => ({
  fetchSessionsOrUndefined: async (name: string) => { mocks.listSessions(name); return mocks.sessions; },
}));
// Its content has tests of its own.
vi.mock('./terminal/TerminalTab', () => ({ default: () => null }));
vi.mock('../../../api/contractClient', () => ({
  callApiWithStatus: async (route: string, args: { params: { id: string } }) => (route === 'GET /api/threads/:id'
    ? { status: 200, body: { conversationList: mocks.listed.map((id) => ({ id })) } }
    : mocks.readSession(args.params.id)),
}));
vi.mock('../../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats, RETRY_DELAYS_MS: [60_000] }));
vi.mock('../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../threads/ThreadView', () => ({ default: () => null }));
// The tabs' own content needs the hub; here only which tabs are open is looked at.
vi.mock('../../chat/ChatTab', () => ({ default: () => null }));
vi.mock('../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
// Only the new screen's own drawing calls this: throwing there breaks it and nothing around it.
vi.mock('./browser/useNextBrowserKeepalive', () => ({
  useNextBrowserKeepalive: () => {
    if (mocks.broken) throw new Error('broken');
  },
}));
vi.mock('../../../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ setActiveProjectId: mocks.theme }) }));
vi.mock('../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: [], allTasks: [{ id: 12, projectId: 5 }], projectsLoaded: true, error: null }),
}));

type Targets = ReturnType<typeof useWorkspaceTargets>;
let targets: Targets;
function Watch() {
  const value = useWorkspaceTargets();
  targets = value;
  const { setActiveTabId } = value;
  // As the current screen leaves it: set before the new one is drawn.
  useLayoutEffect(() => { setActiveTabId('chat:1'); }, [setActiveTabId]);
  return null;
}

async function mount(path: string | { pathname: string; state: unknown }) {
  const router = createMemoryRouter([{
    path: '*',
    element: <HotkeyProvider><WorkspaceTargetsProvider><Watch /><FrameProvider><FrameHost /></FrameProvider></WorkspaceTargetsProvider></HotkeyProvider>,
  }], { initialEntries: [path] });
  await act(async () => { render(<RouterProvider router={router} />); });
  return router;
}
// What the screen shows once it has been drawn, with no tab open.
const drawn = () => screen.findByText('No tabs are open');
const openInCurrent = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open in the current screen' })); });
const notice = () => screen.getByRole('alertdialog', { name: 'The new screen cannot open this yet' });

beforeEach(async () => {
  // jsdom has neither; the tab row scrolls its selected tab into view.
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  localStorage.setItem('azito.workspaceFrame', 'next');
  mocks.broken = false;
  mocks.chats = [];
  mocks.listed = [9];
  mocks.sessions = undefined;
  mocks.readOnly = false;
  mocks.listSessions.mockClear();
  mocks.readSession.mockReset().mockResolvedValue({ status: 404, body: {} });
  await i18n.changeLanguage('en');
});

describe('the new screen', () => {
  it('remembers the project of the URL, leaves the screen theme alone and stops counting the old tab as watched', async () => {
    await mount('/workspace/3');
    await drawn();
    expect(localStorage.getItem('azito.frame.next.activeProject')).toBe('3');
    expect(localStorage.getItem('workspace-active-project')).toBeNull();
    expect(mocks.theme).not.toHaveBeenCalled();
    expect(targets.activeTabId).toBeNull();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('gives the screen no project theme where a project is only remembered', async () => {
    localStorage.setItem('azito.frame.next.activeProject', '3');
    await mount('/settings/appearance');
    await act(async () => {});
    expect(mocks.theme).not.toHaveBeenCalled();
  });

  it('reads the project of a /projects URL too, and opens its tab', async () => {
    const router = await mount('/projects/3');
    expect(await screen.findByRole('tab', { name: '#3' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(localStorage.getItem('azito.frame.next.activeProject')).toBe('3');
  });

  it('keeps a request to open while it cannot be drawn', async () => {
    mocks.broken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = await mount('/workspace/3?chat=9');
    notice();
    await openInCurrent();
    expect(await screen.findByText('current-body')).toBeInTheDocument();
    expect(router.state.location).toMatchObject({ pathname: '/workspace/3', search: '?chat=9' });
  });

  it('offers the way back when it cannot be drawn', async () => {
    mocks.broken = true;
    localStorage.setItem('workspace-active-project', '7');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = await mount('/workspace/3');
    expect(await screen.findByRole('alert')).toHaveTextContent('The new screen cannot be shown');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(targets.activeTabId).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to the current screen' })); });
    expect(localStorage.getItem('azito.workspaceFrame')).toBe('current');
    expect(router.state.location.pathname).toBe('/workspace/7');
  });
});

describe('a request to open something', () => {
  async function expectOpens(router: Awaited<ReturnType<typeof mount>>, pathname: string, search: string, state: unknown) {
    notice();
    await openInCurrent();
    expect(await screen.findByText('current-body')).toBeInTheDocument();
    expect(localStorage.getItem('azito.workspaceFrame')).toBe('current');
    expect(router.state.location).toMatchObject({ pathname, search, state: state ?? null });
  }

  it('takes a task from search or a notification, in its own project', async () => {
    const router = await mount('/workspace/3');
    await drawn();
    await act(async () => { targets.onOpenTask!(12); });
    await expectOpens(router, '/workspace/5', '', { openTaskId: 12 });
  });

  it('takes what a /projects URL asks for', async () => {
    const router = await mount('/projects/3?task=12');
    // The notice keeps what was asked for; the page it was asked on opens its project's tab behind it.
    await screen.findByRole('tab', { name: '#3', hidden: true });
    await expectOpens(router, '/workspace/3', '?task=12', null);
  });

  it.each(['?task=12'])('takes %s from the URL', async (search) => {
    const router = await mount(`/workspace/3${search}`);
    await drawn();
    expect(router.state.location.search).toBe('');
    await expectOpens(router, '/workspace/3', search, null);
  });

  it('stays in the new screen when closed', async () => {
    await mount('/workspace/3?task=12');
    await drawn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await drawn();
  });
});

describe('a request to open a terminal', () => {
  const window4 = [{ name: 'a', kind: 'misao', windows: [{ index: 1, name: 'w', windowId: 4, ref: '{"kind":"misao","workspace":"a","window":"x"}', panes: [] }] }];
  const tabs = () => (JSON.parse(localStorage.getItem('azito.frame.next.tabs') ?? '{"tabs":[]}') as { tabs: { id: string; data: unknown }[] }).tabs;
  const tab = { id: 'terminal:local::w4.1', data: { serverName: 'local', windowId: 4, pane: 1, projectId: 3 } };
  const ask = (target: Parameters<NonNullable<Targets['onOpenInTerminal']>>[0]) => act(async () => { targets.onOpenInTerminal!(target); });

  it('opens a tab for a window asked for by its number, in the project of the screen, and says it was taken', async () => {
    const onAccepted = vi.fn();
    const router = await mount('/workspace/3');
    await drawn();
    await ask({ serverName: 'local', target: 'a:1', windowId: 4, onAccepted });
    expect(tabs()).toMatchObject([tab]);
    expect(onAccepted).toHaveBeenCalled();
    expect(router.state.location.pathname).toBe('/workspace/3');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mocks.listSessions).not.toHaveBeenCalled();
  });

  it.each(['?windowId=4&server=local', '?server=local&target=a%3Aw'])('opens %s from the URL, and takes it off', async (search) => {
    mocks.sessions = window4;
    const router = await mount(`/workspace/3${search}`);
    await act(async () => {});
    expect(tabs()).toMatchObject([tab]);
    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('offers the current screen for a target that names no window here', async () => {
    mocks.sessions = [];
    const router = await mount('/workspace/3');
    await drawn();
    await ask({ serverName: 'local', target: 'a:1' });
    expect(tabs()).toEqual([]);
    notice();
    await openInCurrent();
    expect(router.state.location).toMatchObject({ pathname: '/workspace/3', search: '?server=local&target=a%3A1' });
  });

  it('asks for no listing on a read-only device', async () => {
    mocks.readOnly = true;
    await mount('/workspace/3');
    await ask({ serverName: 'local', target: 'a:1' });
    expect(mocks.listSessions).not.toHaveBeenCalled();
    notice();
  });

  it('hands a request the new screen did not take to the current one, and only then says it was taken', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = await mount('/workspace/3');
    await drawn();
    const onAccepted = vi.fn();
    mocks.broken = true;
    await ask({ serverName: 'local', target: '', windowId: 4, onAccepted });
    notice();
    expect(onAccepted).not.toHaveBeenCalled();
    await openInCurrent();
    expect(router.state.location).toMatchObject({ pathname: '/workspace/3', search: '?windowId=4&server=local' });
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('offers the current screen while the new one cannot be shown', async () => {
    mocks.broken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = await mount('/workspace/3?windowId=4&server=local');
    notice();
    await openInCurrent();
    expect(router.state.location).toMatchObject({ pathname: '/workspace/3', search: '?windowId=4&server=local' });
  });
});

describe('the tab of a new thread', () => {
  const form = () => screen.getAllByRole('tab', { name: 'New thread' });

  it('is opened from the empty screen', async () => {
    await mount('/workspace/3');
    await drawn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New thread' })); });
    expect(form()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Create a project' })).toBeInTheDocument();
  });

  const withATab = { pathname: '/', state: { openTab: { kind: 'thread-archive', data: {} } } };

  it('is opened by the "+" after the screen\'s last tab', async () => {
    await mount(withATab);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'New thread' })); });
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(form()[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('has no "+" on a device that only reads', async () => {
    mocks.readOnly = true;
    await mount(withATab);
    expect(await screen.findByRole('tablist')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New thread' })).toBeNull();
  });

  it('is opened once by the location, which is then cleared', async () => {
    const router = await mount({ pathname: '/', state: { openNewThread: {} } });
    await act(async () => { await router.navigate('/', { state: { openNewThread: {} } }); });
    expect(form()).toHaveLength(1);
    expect(form()[0]).toHaveAttribute('aria-selected', 'true');
    expect(router.state.location.state).toEqual({ tabViews: expect.any(Array) });
  });
});

describe('a request to open a thread from what goes away', () => {
  it('takes the keyboard to the tab', async () => {
    await mount({ pathname: '/', state: { openThread: { threadId: 7, focus: true } } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.getByRole('tabpanel')).toHaveFocus();
  });
});

describe('a request to open a conversation', () => {
  const chat = { projectId: 3, sessionId: 9, title: 'Hi' };
  const tab = () => screen.getByRole('tab', { name: 'Hi' });

  it('opens it in a tab, and takes the state off the location', async () => {
    const router = await mount({ pathname: '/workspace/3', state: { openChat: chat } });
    expect(await screen.findByRole('tab', { name: 'Hi' })).toHaveAttribute('aria-selected', 'true');
    expect(router.state.location.state).toEqual({ tabViews: expect.any(Array) });
    expect(targets.activeTabId).toBe('chat:9');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it.each(['/workspace/3?chat=9', '/projects/3?chat=9'])('opens %s in a tab, and takes it off the URL', async (url) => {
    const router = await mount(url);
    expect(await screen.findByRole('tab', { name: 'Chat' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('keeps one tab for the same conversation asked for twice', async () => {
    const router = await mount({ pathname: '/workspace/3', state: { openChat: chat } });
    await screen.findByRole('tab', { name: 'Hi' });
    await act(async () => { await router.navigate('/workspace/3', { state: { openChat: chat } }); });
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(tab()).toBeInTheDocument();
  });

  it('offers the current screen for a chat asked for while the new one cannot be shown', async () => {
    mocks.broken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = await mount('/workspace/3');
    await screen.findByRole('alert');
    await act(async () => { await router.navigate('/workspace/3', { state: { openChat: chat } }); });
    notice();
    await openInCurrent();
    expect(await screen.findByText('current-body')).toBeInTheDocument();
    expect(router.state.location).toMatchObject({ pathname: '/workspace/3', state: { openChat: chat } });
  });
});

describe('a request to open a thread', () => {
  const found = (taskId: number | null) => ({ status: 200, body: { session: { taskId, projectId: 3 } } });
  const saved = () => JSON.parse(localStorage.getItem('azito.frame.next.tabs')!) as { activeId: string; tabs: { id: string; data: unknown }[] };
  const go = (router: Awaited<ReturnType<typeof mount>>, to: string, state?: unknown) => act(async () => { await router.navigate(to, { state }); });

  it('opens ?thread= in a tab, watches the conversation it names, and takes it off the URL', async () => {
    const router = await mount('/?thread=612&chat=34');
    expect(await screen.findByRole('tab', { name: '#612' })).toHaveAttribute('aria-selected', 'true');
    expect(router.state.location.search).toBe('');
    expect(targets.activeTabId).toBe('chat:34');
  });

  it('keeps the conversation the tab had when none is named', async () => {
    const router = await mount('/?thread=612&chat=34');
    await screen.findByRole('tab', { name: '#612' });
    await go(router, '/?thread=612');
    expect(saved().tabs).toMatchObject([{ id: 'thread:612', data: { threadId: 612, sessionId: 34 } }]);
  });

  it('opens a conversation that is listed in its thread, without reading it', async () => {
    mocks.chats = [{ id: 9, taskId: 612 }];
    await mount({ pathname: '/workspace/3', state: { openChat: { projectId: 3, sessionId: 9, title: 'Hi' } } });
    await screen.findByRole('tab', { name: '#612' });
    expect(targets.activeTabId).toBe('chat:9');
    expect(mocks.readSession).not.toHaveBeenCalled();
  });

  it('reads a conversation that is not listed to find its thread', async () => {
    mocks.readSession.mockResolvedValue(found(612));
    await mount('/workspace/3?chat=9');
    await screen.findByRole('tab', { name: '#612' });
    expect(mocks.readSession).toHaveBeenCalledWith('9');
  });

  it('opens a conversation of no thread in a tab of its own', async () => {
    mocks.readSession.mockResolvedValue(found(null));
    await mount('/workspace/3?chat=9');
    expect(await screen.findByRole('tab', { name: 'Chat' })).toBeInTheDocument();
  });

  it.each(['/workspace/3?chat=8', '/?thread=612&chat=8'])('opens %s of a conversation its thread does not list in a tab of its own', async (url) => {
    mocks.readSession.mockResolvedValue(found(612));
    await mount(url);
    await screen.findByRole('tab', { name: 'Chat' });
    expect(saved().tabs).toMatchObject([{ id: 'chat:8', data: { projectId: 3, sessionId: 8 } }]);
    expect(targets.activeTabId).toBe('chat:8');
  });

  it('leaves a conversation of another thread to the thread the URL names', async () => {
    mocks.readSession.mockResolvedValue(found(700));
    await mount('/?thread=612&chat=8');
    await screen.findByRole('tab', { name: '#612' });
    expect(saved().tabs).toMatchObject([{ id: 'thread:612' }]);
  });

  describe('when the hub does not answer', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mocks.toast.mockClear();
      mocks.readSession.mockReturnValue(new Promise(() => {}));
    });
    afterEach(() => vi.useRealTimers());
    const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(GIVE_UP_MS); });

    it('opens the conversation asked for in a tab of its own', async () => {
      await mount('/workspace/3?chat=9');
      await wait();
      expect(saved().tabs).toMatchObject([{ id: 'chat:9', data: { projectId: 3, sessionId: 9 } }]);
    });

    it('says it cannot be opened where the address does not say of which project', async () => {
      await mount('/?thread=612&chat=9');
      await wait();
      expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), { error: true });
      expect(saved()?.tabs ?? []).toEqual([]);
    });
  });

  it('leaves the selection with the later request when the earlier one is answered after it', async () => {
    let answer!: (value: { status: number; body: unknown }) => void;
    mocks.readSession.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const router = await mount('/workspace/3?chat=9');
    await go(router, '/?thread=700');
    await act(async () => { answer(found(612)); });
    expect(saved()).toMatchObject({ activeId: 'thread:700', tabs: [{ id: 'thread:700' }] });
  });

  it('leaves it on the URL while the new screen cannot be drawn', async () => {
    mocks.broken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = await mount('/?thread=612&chat=34');
    await screen.findByRole('alert');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(router.state.location.search).toBe('?thread=612&chat=34');
  });
});

describe('a request to open a tab by its kind', () => {
  it('opens the archive of threads, read as a saved tab is', async () => {
    const router = await mount({ pathname: '/', state: { openTab: { kind: 'thread-archive', data: {} } } });
    expect(await screen.findByRole('tab', { name: /Archive/ })).toBeInTheDocument();
    expect(router.state.location.state).toEqual({ tabViews: expect.any(Array) });
  });

  it('takes the keyboard to the tab where what asked for it is gone', async () => {
    await mount({ pathname: '/', state: { openTab: { kind: 'thread-archive', data: {}, focus: true } } });
    await waitFor(() => expect(screen.getByRole('tabpanel')).toHaveFocus());
  });

  it.each([
    ['a kind there is none of', { kind: 'board', data: {} }],
    ['data that is not the kind\'s', { kind: 'thread-archive', data: [] }],
    ['a kind that is only inside a thread', { kind: 'conversations', data: { threadId: 1 } }],
  ])('opens nothing for %s, and says so', async (_name, openTab) => {
    await mount({ pathname: '/', state: { openTab } });
    await drawn();
    expect(mocks.toast).toHaveBeenCalledWith('This conversation cannot be opened', { error: true });
    expect(screen.queryByRole('tab')).toBeNull();
  });
});
