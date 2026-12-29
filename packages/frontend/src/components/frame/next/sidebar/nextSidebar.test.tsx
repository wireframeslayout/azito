import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../i18n';
import i18n from 'i18next';
import { AgentActivityProvider } from '../../../../hooks/useAgentActivity';
import { CrossProjectNavigationProvider } from '../../../../hooks/useCrossProjectNavigation';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { WorkspaceTargetsProvider } from '../../../../hooks/useWorkspaceTargets';
import { MOBILE_SHELL_SLOT_ID } from '../../../../hooks/useMobileShellPortalNode';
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
}));

vi.mock('../../../../api/client', () => ({ api: vi.fn(async () => []) }));
vi.mock('../../../../hooks/useNotificationChannel', () => ({ useNotificationChannel: (h: { onAgentActivity?: typeof mocks.send }) => { if (h.onAgentActivity) mocks.send = h.onAgentActivity; } }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [], allTasks: [], projectsLoaded: true, error: null }) }));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('../../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../../../../hooks/useTerminalTheme', () => ({
  useTerminalTheme: () => {
    if (mocks.contentBroken) throw new Error('broken content');
    return { setActiveProjectId: () => {} };
  },
}));
vi.mock('../../../search/GlobalSearch', () => ({
  useOpenGlobalSearch: () => {
    if (mocks.sidebarBroken) throw new Error('broken sidebar');
    return mocks.search;
  },
}));
vi.mock('./AddServerDialog', () => ({ default: () => <div>add-dialog</div> }));
vi.mock('../../../ProjectSidebar', () => ({ default: () => null }));
vi.mock('../../../TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../../../../pages/Workspace', () => ({ default: () => <div>current-body</div> }));
vi.mock('../../../global/GlobalPageShell', () => ({ default: () => <div>global-body</div> }));

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

async function mount(path: string) {
  const router = createMemoryRouter([{
    path: '*',
    element: (
      <HotkeyProvider><FrameProvider><WorkspaceTargetsProvider><CrossProjectNavigationProvider><AgentActivityProvider>
        <div id={MOBILE_SHELL_SLOT_ID} data-testid="outer-slot" />
        <FrameHost />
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
    await act(async () => { await router.navigate('/projects/3'); });
    expect(button('Projects')).toHaveAttribute('aria-current', 'page');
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

  it.each(['/workspace/3', '/settings/appearance'])('asks before opening a terminal from %s, once', async (path) => {
    await mount(path);
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window()));
    await act(async () => { fireEvent.click(screen.getByTitle('win1 · W-1')); });
    expect(screen.getAllByRole('alertdialog', { name: 'The new screen cannot open this yet' })).toHaveLength(1);
  });

  it('asks once for a terminal of a project, opened from a global page', async () => {
    const router = await mount('/settings/appearance');
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window({ projectId: 3 })));
    await act(async () => { fireEvent.click(screen.getByTitle('win1 · W-1')); });
    expect(router.state.location.pathname).toBe('/workspace/3');
    expect(screen.getAllByRole('alertdialog', { name: 'The new screen cannot open this yet' })).toHaveLength(1);
  });

  it('keeps the state of the active windows apart from the current screen', async () => {
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Environments' });
    act(() => mocks.send(window()));
    await press('ACTIVE WINDOWS (1)');
    expect(localStorage.getItem('azito.frame.next.activeWindowsCollapsed')).toBe('1');
    expect(localStorage.getItem('active-windows-collapsed')).toBeNull();
  });

  it('opens in a sheet on a narrow screen, which a chosen destination closes', async () => {
    mocks.mobile = true;
    const router = await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Menu' });
    expect(screen.getByRole('dialog', { name: 'Menu' })).not.toHaveClass('is-open');
    await press('Menu');
    const sheet = screen.getByRole('dialog', { name: 'Menu' });
    expect(within(sheet).queryByRole('button', { name: 'Collapse the sidebar' })).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Projects' })); });
    expect(router.state.location.pathname).toBe('/projects');
    expect(sheet).not.toHaveClass('is-open');
  });

  it('closes the sheet for the search', async () => {
    mocks.mobile = true;
    await mount('/workspace/3');
    await screen.findByRole('button', { name: 'Menu' });
    await press('Menu');
    await press('Search');
    expect(mocks.search).toHaveBeenCalledWith(button('Menu'));
    expect(screen.getByRole('dialog', { name: 'Menu' })).not.toHaveClass('is-open');
  });
});

describe('a failure', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it.each([false, true])('of the sidebar leaves the content and the way back (narrow: %s)', async (mobile) => {
    mocks.sidebarBroken = true;
    mocks.mobile = mobile;
    await mount('/workspace/3');
    expect(await screen.findByText('Nothing here yet')).toBeInTheDocument();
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
