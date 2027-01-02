import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../i18n';
import i18n from 'i18next';
import { AgentActivityProvider } from '../../../../hooks/useAgentActivity';
import { CrossProjectNavigationProvider } from '../../../../hooks/useCrossProjectNavigation';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { WorkspaceTargetsProvider } from '../../../../hooks/useWorkspaceTargets';
import { MOBILE_SHELL_SLOT_ID, MOBILE_STATUS_SLOT_ID } from '../../../../hooks/useMobileShellPortalNode';
import { FrameProvider } from '../../FrameProvider';
import FrameHost from '../../FrameHost';
import type { AgentActivityPayload } from '../../../../types/notification';
import { SIDEBAR_KEY } from './useSidebarLayout';
// Loaded up front: the lazy sidebar would otherwise take longer than a query waits for.
import './NextSidebarRoot';
import '../NextFrame';

const mocks = vi.hoisted(() => ({
  send: (_payload: unknown) => {},
  readOnly: false,
  mobile: false,
  sidebarBroken: false,
  contentBroken: false,
  search: vi.fn(),
  widen: new Set<() => void>(),
  resized: new Set<() => void>(),
}));

vi.mock('../../../../api/client', () => ({ api: vi.fn(async () => []) }));
vi.mock('../../../../hooks/useNotificationChannel', () => ({ useNotificationChannel: (h: { onAgentActivity?: typeof mocks.send }) => { if (h.onAgentActivity) mocks.send = h.onAgentActivity; } }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [], RETRY_DELAYS_MS: [60_000] }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [], allTasks: [], projectsLoaded: true, error: null }) }));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../../hooks/useIsMobile', async () => {
  const { useEffect, useState } = await import('react');
  return {
    useIsMobile: () => {
      const [, redraw] = useState(0);
      useEffect(() => {
        const update = () => redraw((n) => n + 1);
        mocks.widen.add(update);
        return () => { mocks.widen.delete(update); };
      }, []);
      return mocks.mobile;
    },
  };
});
vi.mock('../../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
// Only the content of the new screen calls this: throwing there breaks it and not the sidebar.
vi.mock('../browser/useNextBrowserKeepalive', () => ({
  useNextBrowserKeepalive: () => {
    if (mocks.contentBroken) throw new Error('broken content');
  },
}));
vi.mock('../../../search/GlobalSearch', () => ({
  useOpenGlobalSearch: () => {
    if (mocks.sidebarBroken) throw new Error('broken sidebar');
    return mocks.search;
  },
}));
// Its content has tests of its own.
vi.mock('../terminal/TerminalTab', () => ({ default: () => null }));
vi.mock('./AddServerDialog', () => ({ default: () => <div>add-dialog</div> }));
vi.mock('../../../ProjectSidebar', () => ({ default: () => null }));
vi.mock('../../../TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../../../../pages/Workspace', () => ({ default: () => <div>current-body</div> }));
vi.mock('../../../global/GlobalPageShell', () => ({ default: () => <div>global-body</div> }));

vi.stubGlobal('ResizeObserver', class {
  constructor(private readonly update: () => void) {}
  observe() { mocks.resized.add(this.update); }
  unobserve() {}
  disconnect() { mocks.resized.delete(this.update); }
});

async function mount(path: string) {
  const router = createMemoryRouter([{
    path: '*',
    element: (
      <HotkeyProvider><FrameProvider><WorkspaceTargetsProvider><CrossProjectNavigationProvider><AgentActivityProvider>
        <div id={MOBILE_SHELL_SLOT_ID} data-testid="outer-slot" />
        <FrameHost />
        <div id={MOBILE_STATUS_SLOT_ID} />
      </AgentActivityProvider></CrossProjectNavigationProvider></WorkspaceTargetsProvider></FrameProvider></HotkeyProvider>
    ),
  }], { initialEntries: [path] });
  await act(async () => { render(<RouterProvider router={router} />); });
  return router;
}
const window = (over: Partial<AgentActivityPayload> = {}): AgentActivityPayload => ({
  serverName: 'local', target: 's:1', windowId: 1, label: 'win1', running: true, source: 'manual', operation: false, ...over,
});
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => act(async () => { fireEvent.click(button(name)); });

beforeEach(async () => {
  Element.prototype.scrollIntoView = () => {};
  localStorage.clear();
  localStorage.setItem('azito.workspaceFrame', 'next');
  Object.assign(mocks, { readOnly: false, mobile: false, sidebarBroken: false, contentBroken: false });
  await i18n.changeLanguage('en');
});

describe('the sidebar of the new screen', () => {
  it('marks the page that is open', async () => {
    const router = await mount('/settings/appearance');
    expect(await screen.findByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    await press('Environments');
    expect(router.state.location.pathname).toBe('/servers');
    expect(button('Environments')).toHaveAttribute('aria-current', 'page');
    expect(button('Settings')).not.toHaveAttribute('aria-current');
    await act(async () => { await router.navigate('/projects'); });
    expect(button('Projects')).toHaveAttribute('aria-current', 'page');
  });

  it('has "New thread" first among its rows, which asks the screen for the form', async () => {
    const router = await mount('/settings/appearance');
    await screen.findByRole('button', { name: 'New thread' });
    const rows = screen.getByRole('navigation', { name: 'Destinations' }).querySelectorAll('li > button:first-child');
    expect(rows[0]).toHaveTextContent('New thread');
    await press('New thread');
    expect(router.state.location.pathname).toBe('/');
  });

  it('has no "New thread" on a read device', async () => {
    mocks.readOnly = true;
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    expect(screen.queryByRole('button', { name: 'New thread' })).not.toBeInTheDocument();
  });

  it('opens the add dialog from the environments row, and not on a read device', async () => {
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    await press('Add environment');
    expect(screen.getByText('add-dialog')).toBeInTheDocument();
  });

  it('has no "+" on a read device', async () => {
    mocks.readOnly = true;
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    expect(screen.queryByRole('button', { name: 'Add environment' })).not.toBeInTheDocument();
  });

  it('folds away, keeps that, and moves the focus to the button that undoes it', async () => {
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    await press('Collapse the sidebar');
    expect(screen.queryByRole('button', { name: 'Environments' })).not.toBeInTheDocument();
    expect(button('Open the sidebar')).toHaveFocus();
    expect(JSON.parse(localStorage.getItem(SIDEBAR_KEY)!)).toMatchObject({ v: 1, collapsed: true });
    await press('Open the sidebar');
    expect(button('Collapse the sidebar')).toHaveFocus();
  });

  const openedTerminals = () => (JSON.parse(localStorage.getItem('azito.frame.next.tabs') ?? '{"tabs":[]}') as { tabs: { id: string }[] }).tabs
    .map((tab) => tab.id);

  it.each(['/workspace/3', '/settings/appearance'])('opens a terminal from %s in one tab', async (path) => {
    await mount(path);
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window()));
    await act(async () => { fireEvent.click(screen.getByTitle('win1 · W-1')); });
    expect(openedTerminals()).toEqual(['terminal:local::w1.1']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('opens a terminal of a project from a global page, in the project', async () => {
    const router = await mount('/settings/appearance');
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window({ projectId: 3 })));
    await act(async () => { fireEvent.click(screen.getByTitle('win1 · W-1')); });
    expect(router.state.location.pathname).toBe('/workspace/3');
    expect(openedTerminals()).toEqual(['terminal:local::w1.1']);
  });

  it('keeps the state of the active windows apart from the current screen', async () => {
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window()));
    await press('ACTIVE WINDOWS (1)');
    expect(localStorage.getItem('azito.frame.next.activeWindowsCollapsed')).toBe('1');
    expect(localStorage.getItem('active-windows-collapsed')).toBeNull();
  });

  const bottomMenu = () => within(screen.getByRole('navigation', { name: 'Bottom menu' }));

  it('has a menu at the bottom of a narrow screen, whose "Menu" opens a sheet that a destination closes', async () => {
    mocks.mobile = true;
    const router = await mount('/workspace/3');
    await screen.findByRole('navigation', { name: 'Bottom menu' });
    expect(screen.getByRole('dialog', { name: 'Menu' })).not.toHaveClass('is-open');
    await press('Menu');
    const sheet = screen.getByRole('dialog', { name: 'Menu' });
    expect(within(sheet).queryByRole('button', { name: 'Collapse the sidebar' })).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Environments' })); });
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/servers'));
    expect(sheet).not.toHaveClass('is-open');
    expect(bottomMenu().getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-current', 'page');
    // Back goes to where the sheet was opened from, not to the sheet.
    await act(async () => { await router.navigate(-1); });
    expect(router.state.location.pathname).toBe('/workspace/3');
    expect(screen.getByRole('dialog', { name: 'Menu' })).not.toHaveClass('is-open');
  });

  it('closes the sheet for the search', async () => {
    mocks.mobile = true;
    await mount('/workspace/3');
    await screen.findByRole('navigation', { name: 'Bottom menu' });
    await press('Menu');
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Search' })); });
    await vi.waitFor(() => expect(mocks.search).toHaveBeenCalled());
    expect(screen.getByRole('dialog', { name: 'Menu' })).not.toHaveClass('is-open');
  });

  it('shows the threads first where nothing is open, and goes back to them from what was chosen elsewhere', async () => {
    mocks.mobile = true;
    const router = await mount('/');
    const list = await screen.findByRole('region', { name: 'Thread list' });
    await vi.waitFor(() => expect(list).not.toHaveAttribute('inert'));
    expect(bottomMenu().getByRole('button', { name: 'Threads' })).toHaveAttribute('aria-current', 'page');
    await act(async () => { fireEvent.click(bottomMenu().getByRole('button', { name: 'Projects' })); });
    expect(router.state.location.pathname).toBe('/projects');
    expect(list).toHaveAttribute('inert');
    expect(bottomMenu().getByRole('button', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
    await act(async () => { await router.navigate(-1); });
    expect(list).not.toHaveAttribute('inert');
  });

  it('opens the list over what is open, and "back" closes it', async () => {
    mocks.mobile = true;
    const router = await mount('/workspace/3');
    await screen.findByRole('navigation', { name: 'Bottom menu' });
    await act(async () => { fireEvent.click(bottomMenu().getByRole('button', { name: 'New' })); });
    const list = screen.getByRole('region', { name: 'Thread list' });
    await vi.waitFor(() => expect(list).toHaveAttribute('inert'));
    expect(bottomMenu().getByRole('button', { name: 'New' })).toHaveAttribute('aria-current', 'page');
    await act(async () => { fireEvent.click(bottomMenu().getByRole('button', { name: 'Threads' })); });
    expect(list).not.toHaveAttribute('inert');
    await act(async () => { await router.navigate(-1); });
    expect(list).toHaveAttribute('inert');
  });

  it('has no "New" on a read device', async () => {
    mocks.mobile = true;
    mocks.readOnly = true;
    await mount('/workspace/3');
    await screen.findByRole('navigation', { name: 'Bottom menu' });
    expect(bottomMenu().queryByRole('button', { name: 'New' })).not.toBeInTheDocument();
    expect(bottomMenu().getAllByRole('button')).toHaveLength(4);
  });
});

describe('the focus and the handle of the sidebar', () => {
  const widen = () => act(async () => { mocks.mobile = false; mocks.widen.forEach((update) => update()); });

  it('leaves the focus on the row under the list when its terminal is not opened after all', async () => {
    mocks.mobile = true;
    mocks.contentBroken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Menu' });
    act(() => mocks.send(window()));
    await act(async () => { fireEvent.click(within(screen.getByRole('navigation', { name: 'Bottom menu' })).getByRole('button', { name: 'Threads' })); });
    const row = screen.getByTitle('win1 · W-1');
    row.focus();
    await act(async () => { fireEvent.click(row); });
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    await act(async () => { fireEvent.click(cancel); });
    await vi.waitFor(() => expect(row).toHaveFocus());
  });

  it('gives the focus to the column when the screen is widened with the sheet open', async () => {
    mocks.mobile = true;
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Menu' });
    await press('Menu');
    await widen();
    await vi.waitFor(() => expect(button('Collapse the sidebar')).toHaveFocus());
  });

  it('leaves the focus alone when the screen is widened with the sheet closed', async () => {
    mocks.mobile = true;
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Menu' });
    await widen();
    expect(button('Collapse the sidebar')).not.toHaveFocus();
  });

  it('tells the drawn width and its limit, and follows the window without saving', async () => {
    let row = 769;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const width = this.tagName === 'ASIDE' ? Math.min(600, row - 320) : row;
      return { width } as DOMRect;
    });
    localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ v: 1, width: 600 }));
    await mount('/workspace/3');
    const handle = await screen.findByRole('separator', { name: 'Sidebar width' });
    expect(handle).toHaveAttribute('aria-valuenow', '449');
    expect(handle).toHaveAttribute('aria-valuemax', '449');
    row = 1440;
    act(() => mocks.resized.forEach((update) => update()));
    expect(handle).toHaveAttribute('aria-valuenow', '600');
    expect(handle).toHaveAttribute('aria-valuemax', '600');
    expect(JSON.parse(localStorage.getItem(SIDEBAR_KEY)!)).toEqual({ v: 1, width: 600 });
  });

  it('shows on the settings button that the settings are open', async () => {
    const router = await mount('/settings/appearance');
    const gear = await screen.findByRole('button', { name: 'Settings' });
    expect(gear.style.color).toBe('var(--accent)');
    expect(gear.style.background).toBe('var(--selected-bg-strong)');
    await act(async () => { await router.navigate('/servers'); });
    expect(gear.style.color).toBe('var(--text-dim)');
  });
});

describe('a finished window', () => {
  async function pressFinished() {
    // A terminal is asked about only while the new screen cannot be shown.
    mocks.contentBroken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window()));
    act(() => mocks.send(window({ running: false, reason: 'completed' })));
    await act(async () => { fireEvent.click(screen.getByTitle(/win1 · W-1/)); });
  }
  const unseen = () => screen.queryByRole('button', { name: 'Clear history' }) === null;

  it('stays unseen when it is not opened after all', async () => {
    await pressFinished();
    await press('Cancel');
    expect(unseen()).toBe(true);
  });

  it('is seen once it is opened in the current screen', async () => {
    await pressFinished();
    expect(unseen()).toBe(true);
    await press('Open in the current screen');
    expect(await screen.findByText('current-body')).toBeInTheDocument();
    const saved = Object.values(localStorage).join();
    expect(saved).toContain('"seenAt"');
  });

  it('is seen once its terminal is opened in a tab', async () => {
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window()));
    act(() => mocks.send(window({ running: false, reason: 'completed' })));
    await act(async () => { fireEvent.click(screen.getByTitle(/win1 · W-1/)); });
    expect(Object.values(localStorage).join()).toContain('"seenAt"');
  });
});

describe('a failure', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it.each([false, true])('of the sidebar leaves the content and the way back (narrow: %s)', async (mobile) => {
    mocks.sidebarBroken = true;
    mocks.mobile = mobile;
    await mount('/workspace/3');
    expect(await screen.findByText('No tabs are open')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Projects' })).not.toBeInTheDocument();
    await press('Back to the current screen');
    expect(await screen.findByText('current-body')).toBeInTheDocument();
  });

  it('of the content leaves the sidebar', async () => {
    mocks.contentBroken = true;
    await mount('/workspace/3');
    expect(await screen.findByRole('alert')).toHaveTextContent('The new screen cannot be shown');
    expect(await screen.findByRole('button', { name: 'Environments' })).toBeInTheDocument();
  });
});
