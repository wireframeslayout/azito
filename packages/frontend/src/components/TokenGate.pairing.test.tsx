// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TokenGate } from './TokenGate';
import { getUiToken, isTokenNeverExpiring } from '../api/token';
import { api } from '../api/client';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const respond = (status: number, body: unknown) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

async function register(code: string, { neverExpires = false } = {}): Promise<void> {
  render(<TokenGate><div>app</div></TokenGate>);
  fireEvent.click(screen.getByRole('tab', { name: 'tokenGate.methodPairing' }));
  fireEvent.change(screen.getByLabelText('tokenGate.pairing.code'), { target: { value: code } });
  fireEvent.change(screen.getByLabelText('tokenGate.pairing.name'), { target: { value: 'phone' } });
  if (neverExpires) fireEvent.click(screen.getByRole('checkbox', { name: 'tokenGate.pairing.neverExpires' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tokenGate.pairing.register' })); });
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => vi.unstubAllGlobals());

it('registers with a code and keeps the token where the UI token is kept', async () => {
  const fetch = respond(200, { token: 'azt.client.1.abc' });
  await register('abcd-efgh');
  expect(screen.getByText('app')).toBeInTheDocument();
  expect(getUiToken()).toBe('azt.client.1.abc');
  const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/pairing/claim');
  expect(JSON.parse(options.body as string)).toMatchObject({ code: 'ABCD-EFGH', name: 'phone' });
});

it.each([
  ['keeps the usual 60 days unless asked', false],
  ['keeps the token without an expiry when asked', true],
])('%s', async (_name, neverExpires) => {
  respond(200, { token: 'azt.client.1.abc' });
  await register('abcd-efgh', { neverExpires });
  expect(isTokenNeverExpiring()).toBe(neverExpires);
});

it('explains the expiry choice with the pairing code, and the fixed 60 days only with the UI token', () => {
  render(<TokenGate><div>app</div></TokenGate>);
  expect(screen.getByText('tokenGate.storageDuration')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'tokenGate.methodPairing' }));
  expect(screen.queryByText('tokenGate.storageDuration')).toBeNull();
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByRole('checkbox')).toHaveAccessibleDescription('tokenGate.pairing.neverExpiresHint');
});

it.each([
  [400, { error: 'invalid_code' }, 'tokenGate.pairing.invalidCode'],
  [429, { error: 'too_many_attempts', retryAfterSeconds: 90 }, 'tokenGate.pairing.tooManyAttempts'],
  [500, {}, 'tokenGate.pairing.failed'],
])('says why a code was not accepted (%s)', async (status, body, message) => {
  respond(status, body);
  await register('abcd-efgh');
  expect(screen.getByRole('alert')).toHaveTextContent(message);
  expect(getUiToken()).toBe('');
});

it('ties a missing name to the name input, not to the code', async () => {
  render(<TokenGate><div>app</div></TokenGate>);
  fireEvent.click(screen.getByRole('tab', { name: 'tokenGate.methodPairing' }));
  fireEvent.change(screen.getByLabelText('tokenGate.pairing.code'), { target: { value: 'ABCD-EFGH' } });
  fireEvent.change(screen.getByLabelText('tokenGate.pairing.name'), { target: { value: '' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tokenGate.pairing.register' })); });
  expect(screen.getByLabelText('tokenGate.pairing.name')).toHaveAccessibleDescription('tokenGate.pairing.nameRequired');
  expect(screen.getByLabelText('tokenGate.pairing.code')).toHaveAttribute('aria-invalid', 'false');
});

it('says why a revoked device is back at the prompt, and offers the pairing code', async () => {
  localStorage.setItem('azito_ui_token', JSON.stringify({ token: `azt.client.1.${'a'.repeat(64)}`, expiresAt: Date.now() + 60_000 }));
  respond(401, {});
  render(<TokenGate><div>app</div></TokenGate>);
  await act(async () => { await api('/x').catch(() => {}); });
  expect(screen.getByRole('status')).toHaveTextContent('errors.deviceRevoked');
  expect(screen.getByLabelText('tokenGate.pairing.code')).toBeInTheDocument();
});
