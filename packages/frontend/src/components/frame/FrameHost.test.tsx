import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from 'i18next';
import FrameHost from './FrameHost';
import { FrameProvider, useFrame } from './FrameProvider';
import { useReturnToCurrentFrame } from './useReturnToCurrentFrame';
import { FRAME_STORAGE_KEY } from './frameChoice';

const seen = vi.hoisted(() => ({ workspace: [] as string[], globalMounts: 0, sidebarImported: false, sidebarMounts: 0 }));

vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../ProjectSidebar', () => ({ default: () => <div>rail</div> }));
vi.mock('../TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../../pages/Workspace', () => ({
  default: function Workspace() {
    const { pathname } = useLocation();
    useEffect(() => { seen.workspace.push(pathname); }, [pathname]);
    return <div>current-body</div>;
  },
}));
vi.mock('./NextFrameHost', () => ({
  default: function Next() {
    const returnToCurrent = useReturnToCurrentFrame();
    return <div>next-body<button onClick={returnToCurrent}>return</button></div>;
  },
}));
vi.mock('./next/sidebar/NextSidebarRoot', () => {
  seen.sidebarImported = true;
  return {
    default: function Sidebar() {
      useEffect(() => { seen.sidebarMounts++; }, []);
      return <div>next-sidebar</div>;
    },
  };
});
vi.mock('../global/GlobalPageShell', () => ({
  default: function Shell() {
    const { frame, switchFrame } = useFrame();
    const [typed, setTyped] = useState('');
    useEffect(() => { seen.globalMounts++; }, []);
    return (
      <div>
        <input aria-label="field" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button onClick={() => void switchFrame(frame === 'current' ? 'next' : 'current')}>switch</button>
      </div>
    );
  },
}));

function mount(path: string) {
  const router = createMemoryRouter([{ path: '*', element: <FrameProvider><FrameHost /></FrameProvider> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(async () => {
  localStorage.clear();
  seen.workspace = [];
  seen.globalMounts = 0;
  seen.sidebarMounts = 0;
  await i18n.changeLanguage('en');
});

it('does not load the new sidebar in the current screen, and keeps it over a round trip to a global page', async () => {
  const router = mount('/workspace/3');
  await screen.findByText('current-body');
  expect(seen.sidebarImported).toBe(false);

  await act(async () => { await router.navigate('/settings/appearance'); });
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'switch' })); });
  expect(await screen.findByText('next-sidebar')).toBeVisible();
  await act(async () => { await router.navigate('/workspace/3'); });
  await act(async () => { await router.navigate('/settings/appearance'); });
  expect(screen.getByText('next-sidebar')).toBeVisible();
  expect(seen.sidebarMounts).toBe(1);
});

it('draws only the chosen frame and leaves the settings page as it was', async () => {
  mount('/settings/appearance');
  await screen.findByText('current-body');
  const field = await screen.findByRole('textbox', { name: 'field' });
  fireEvent.change(field, { target: { value: 'kept' } });

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'switch' })); });
  expect(screen.getByText('next-body')).toBeInTheDocument();
  expect(screen.queryByText('current-body')).not.toBeInTheDocument();
  expect(screen.queryByText('rail')).not.toBeInTheDocument();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'switch' })); });
  expect(await screen.findByText('current-body')).toBeInTheDocument();
  expect(screen.queryByText('next-body')).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'field' })).toBe(field);
  expect(field).toHaveValue('kept');
  expect(seen.globalMounts).toBe(1);
});

it.each(['/workspace/3', '/projects/3'])('goes back from %s to the project the current screen had, without showing it that URL first', async (url) => {
  localStorage.setItem(FRAME_STORAGE_KEY, 'next');
  localStorage.setItem('workspace-active-project', '7');
  const router = mount(url);

  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'return' })); });

  expect(await screen.findByText('current-body')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/workspace/7');
  expect(seen.workspace).toEqual(['/workspace/7']);
});

it('keeps the project the current screen was opened with across a round trip from the settings', async () => {
  const router = mount('/workspace/5');
  await screen.findByText('current-body');
  await act(async () => { await router.navigate('/settings/appearance'); });
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'switch' })); });

  expect(screen.getByText('next-body')).toBeInTheDocument();
  expect(localStorage.getItem('workspace-active-project')).toBe('5');
});

// Another tab of the browser shares the saved project.
async function leaveForNewScreen() {
  const router = mount('/workspace/3');
  await screen.findByText('current-body');
  await act(async () => { await router.navigate('/settings/appearance'); });
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'switch' })); });
  localStorage.setItem('workspace-active-project', '9');
  return router;
}

it('goes back to the project this tab showed, not the one another tab saved', async () => {
  const router = await leaveForNewScreen();
  await act(async () => { await router.navigate('/workspace/4'); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'return' })); });

  expect(await screen.findByText('current-body')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/workspace/3');
  expect(localStorage.getItem('workspace-active-project')).toBe('3');
});

it('gives the current screen this tab\'s project when switched back from the settings', async () => {
  await leaveForNewScreen();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'switch' })); });

  expect(localStorage.getItem('workspace-active-project')).toBe('3');
});
