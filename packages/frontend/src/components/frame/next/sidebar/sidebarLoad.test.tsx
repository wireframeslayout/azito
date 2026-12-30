import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import '../../../../i18n';
import i18n from 'i18next';
import { FrameProvider } from '../../FrameProvider';
import NextSidebarHost from '../../NextSidebarHost';

vi.mock('./NextSidebarRoot', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));

it('offers the way back when the sidebar cannot be loaded', async () => {
  await i18n.changeLanguage('en');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.setItem('azito.workspaceFrame', 'next');
  const router = createMemoryRouter([{ path: '*', element: <FrameProvider><NextSidebarHost /></FrameProvider> }], { initialEntries: ['/settings/appearance'] });
  render(<RouterProvider router={router} />);

  const back = await screen.findByRole('button', { name: 'Back to the current screen' });
  await act(async () => { fireEvent.click(back); });
  expect(localStorage.getItem('azito.workspaceFrame')).toBe('current');
});
