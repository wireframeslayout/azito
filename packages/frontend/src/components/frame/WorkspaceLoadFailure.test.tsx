import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from 'i18next';
import FrameHost from './FrameHost';

vi.mock('../ProjectSidebar', () => ({ default: () => null }));
vi.mock('../TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../../pages/Workspace', () => { throw new TypeError('Failed to fetch dynamically imported module'); });

it('offers a reload when the current screen cannot be loaded', async () => {
  await i18n.changeLanguage('en');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const router = createMemoryRouter([{ path: '*', element: <FrameHost /> }], { initialEntries: ['/workspace/1'] });
  render(<RouterProvider router={router} />);

  expect(await screen.findByRole('alert')).toHaveTextContent('The screen cannot be loaded');
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
});
