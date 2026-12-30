import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from 'i18next';
import GlobalPageLayout from './GlobalPageLayout';

const mocks = vi.hoisted(() => ({ frame: 'current' }));
vi.mock('../frame/FrameProvider', () => ({ useFrame: () => ({ frame: mocks.frame }) }));

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('workspace-active-project', '7');
  await i18n.changeLanguage('en');
});

it.each([
  ['current', '3', '/workspace/7'],
  ['next', '3', '/workspace/3'],
  ['next', null, '/'],
])('goes back to the project of the %s screen (the new one remembers %s)', async (frame, remembered, path) => {
  mocks.frame = frame;
  if (remembered) localStorage.setItem('azito.frame.next.activeProject', remembered);
  const router = createMemoryRouter([{ path: '*', element: <GlobalPageLayout title="Settings">body</GlobalPageLayout> }], { initialEntries: ['/settings/appearance'] });
  render(<RouterProvider router={router} />);
  fireEvent.click(screen.getByRole('button'));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(path));
});
