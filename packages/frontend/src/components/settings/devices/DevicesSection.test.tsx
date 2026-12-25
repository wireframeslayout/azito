// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import DevicesSection from './DevicesSection';
import { HotkeyProvider } from '../../../hooks/useHotkeys';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const phone = { id: 3, name: 'Phone', kind: 'mobile', scope: 'read', createdAt: '2026-01-01 00:00:00', lastUsedAt: null, revokedAt: null };

function hub(answers: Record<string, unknown>) {
  const fetch = vi.fn(async (url: string, _options?: RequestInit) => new Response(JSON.stringify(answers[url] ?? {}), { status: url in answers ? 200 : 500 }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it('tells a registered device where devices are managed, without asking for the list', async () => {
  const fetch = hub({ '/api/auth/me': { kind: 'client', client: phone } });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  expect(await screen.findByText('devices.restricted')).toBeInTheDocument();
  expect(screen.getByText('devices.thisDevice')).toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me']);
});

it('lists devices and revokes one after confirmation', async () => {
  const fetch = hub({ '/api/auth/me': { kind: 'operator' }, '/api/clients': [phone], '/api/clients/3/revoke': phone });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'devices.revokeLabel' }));
  expect(fetch.mock.calls.some(([url]) => url === '/api/clients/3/revoke')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'devices.revoke' }));
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url === '/api/clients/3/revoke')).toBe(true));
});

it('shows the empty and the failed list', async () => {
  hub({ '/api/auth/me': { kind: 'operator' }, '/api/clients': [] });
  const { unmount } = render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  expect(await screen.findByText('devices.empty')).toBeInTheDocument();
  unmount();
  hub({ '/api/auth/me': { kind: 'operator' }, '/api/clients': { error: 'boom' } });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent('devices.loadFailed');
});

it('names the rename input and ties the error to it', async () => {
  hub({ '/api/auth/me': { kind: 'operator' }, '/api/clients': [phone] });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'devices.renameLabel' }));
  const input = screen.getByRole('textbox', { name: 'devices.name' });
  fireEvent.change(input, { target: { value: ' ' } });
  fireEvent.click(screen.getByRole('button', { name: 'common:actions.save' }));
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(input).toHaveAccessibleDescription('devices.nameRequired');
});
