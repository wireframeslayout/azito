// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getUiToken, isTokenNeverExpiring, NEVER_EXPIRES, setUiToken } from '../../../api/token';
import DevicesSection from './DevicesSection';
import { HotkeyProvider } from '../../../hooks/useHotkeys';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const phone = { id: 3, name: 'Phone', kind: 'mobile', scope: 'read', createdAt: '2026-01-01 00:00:00', lastUsedAt: null, revokedAt: null };

const DEVICE_TOKEN = 'azt.client.3.x';
const UI_TOKEN = 'a'.repeat(64);

function hub(answers: Record<string, unknown>) {
  const fetch = vi.fn(async (url: string, _options?: RequestInit) => new Response(JSON.stringify(answers[url] ?? {}), { status: url in answers ? 200 : 500 }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

it('tells a registered device where devices are managed, without asking for the list', async () => {
  const fetch = hub({ '/api/auth/me': { kind: 'client', client: phone } });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  expect(await screen.findByText('devices.restricted')).toBeInTheDocument();
  expect(screen.getByText('devices.thisDevice')).toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me']);
});

it('lets a sub-client switch its own expiry, without asking the hub', async () => {
  setUiToken(DEVICE_TOKEN);
  const fetch = hub({ '/api/auth/me': { kind: 'client', client: phone } });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  const toggle = await screen.findByRole('checkbox', { name: 'devices.expiry.label' });
  expect(toggle).not.toBeChecked();
  expect(toggle).toHaveAccessibleDescription('devices.expiry.standard');
  fireEvent.click(toggle);
  expect(toggle).toBeChecked();
  expect(toggle).toHaveAccessibleDescription('devices.expiry.never');
  expect(isTokenNeverExpiring()).toBe(true);
  fireEvent.click(toggle);
  expect(isTokenNeverExpiring()).toBe(false);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me']);
});

it('follows an expiry switched in another tab', async () => {
  setUiToken(DEVICE_TOKEN);
  hub({ '/api/auth/me': { kind: 'client', client: phone } });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  const toggle = await screen.findByRole('checkbox', { name: 'devices.expiry.label' });
  const otherTab = (expiresAt: number) => act(() => {
    localStorage.setItem('azito_ui_token', JSON.stringify({ token: DEVICE_TOKEN, expiresAt }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'azito_ui_token' }));
  });
  otherTab(NEVER_EXPIRES);
  expect(toggle).toBeChecked();
  otherTab(Date.now() + 60_000);
  expect(toggle).not.toBeChecked();
});

it('says why the expiry was not changed when the browser cannot save it', async () => {
  setUiToken(DEVICE_TOKEN);
  hub({ '/api/auth/me': { kind: 'client', client: phone } });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  const toggle = await screen.findByRole('checkbox', { name: 'devices.expiry.label' });
  const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  fireEvent.click(toggle);
  refuse.mockRestore();
  expect(screen.getByRole('alert')).toHaveTextContent('devices.expiry.failed');
  expect(toggle).not.toBeChecked();
  expect(isTokenNeverExpiring()).toBe(false);
});

it('does not claim no expiry when the token is only kept for this tab', async () => {
  const write = Storage.prototype.setItem;
  const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (this === localStorage) throw new DOMException('full', 'QuotaExceededError');
    write.call(this, key, value);
  });
  setUiToken(DEVICE_TOKEN);
  hub({ '/api/auth/me': { kind: 'client', client: phone } });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  const toggle = await screen.findByRole('checkbox', { name: 'devices.expiry.label' });
  fireEvent.click(toggle);
  expect(screen.getByRole('alert')).toHaveTextContent('devices.expiry.failed');
  expect(toggle).not.toBeChecked();
  expect(getUiToken()).toBe(DEVICE_TOKEN);
  refuse.mockRestore();
  sessionStorage.clear();
});

it('offers no expiry choice to the management client', async () => {
  hub({ '/api/auth/me': { kind: 'operator' }, '/api/clients': [] });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  expect(await screen.findByText('devices.empty')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: 'devices.expiry.label' })).toBeNull();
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


/** The sub-client's screen with the UI token entered; `answer` is what the hub says about it. */
async function enterUiToken(answer: () => Promise<Response>) {
  setUiToken(DEVICE_TOKEN);
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  const fetch = vi.fn(async (_url: string, options?: RequestInit) => {
    const bearer = new Headers(options?.headers).get('Authorization');
    return bearer === `Bearer ${UI_TOKEN}` ? answer() : new Response(JSON.stringify({ kind: 'client', client: phone }));
  });
  vi.stubGlobal('fetch', fetch);
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'devices.toManagement.title' }));
  const input = screen.getByLabelText('devices.toManagement.token');
  fireEvent.change(input, { target: { value: UI_TOKEN } });
  fireEvent.click(screen.getByRole('button', { name: 'devices.toManagement.confirm' }));
  return { reload, input };
}

it('makes a sub-client the management client once the hub has taken the UI token', async () => {
  const { reload } = await enterUiToken(async () => new Response(JSON.stringify({ kind: 'operator' })));
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(getUiToken()).toBe(UI_TOKEN);
});

it.each([
  ['a wrong token', async () => new Response('{}', { status: 401 }), 'refused'],
  ['a task token', async () => new Response('{}', { status: 403 }), 'refused'],
  ["another device's token", async () => new Response(JSON.stringify({ kind: 'client', client: phone })), 'refused'],
  ['a hub in trouble', async () => new Response('{}', { status: 502 }), 'unreachable'],
  ['no hub', async () => { throw new TypeError('offline'); }, 'unreachable'],
])('keeps the device token after %s', async (_name, answer, reason) => {
  const { reload, input } = await enterUiToken(answer);
  await waitFor(() => expect(input).toHaveAccessibleDescription(`devices.toManagement.${reason}`));
  expect(getUiToken()).toBe(DEVICE_TOKEN);
  expect(reload).not.toHaveBeenCalled();
});

it('says what a management client loses, and the way back, before it becomes a sub-client', async () => {
  const fetch = hub({ '/api/auth/me': { kind: 'operator' }, '/api/clients': [] });
  render(<HotkeyProvider><DevicesSection /></HotkeyProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'devices.toSub.title' }));
  for (const line of ['lost', 'last', 'back']) expect(screen.getByText(`devices.toSub.${line}`)).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => url === '/api/pairing-codes')).toBe(false);
});
