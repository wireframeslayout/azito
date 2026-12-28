// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PairingOffer from './PairingOffer';
import { HotkeyProvider } from '../hooks/useHotkeys';
import { getUiToken, isTokenNeverExpiring, setUiToken } from '../api/token';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const auth = vi.hoisted(() => ({ self: { kind: 'operator' } as { kind: string } | null }));
vi.mock('../hooks/useAuthSelf', () => ({ useAuthSelf: () => auth }));

const reload = vi.fn();
beforeEach(() => {
  localStorage.clear();
  auth.self = { kind: 'operator' };
  setUiToken('a'.repeat(64));
  vi.stubGlobal('location', { ...window.location, hash: '', reload });
});
afterEach(() => { vi.unstubAllGlobals(); reload.mockClear(); });

it('asks a signed-in browser before it becomes the new device, then reloads with the device token', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ token: 'azt.client.1.x' }), { status: 200 })));
  render(<HotkeyProvider><PairingOffer /></HotkeyProvider>);
  expect(screen.queryByRole('dialog')).toBeNull();
  // A pairing address opened in the same tab only changes the fragment.
  window.location.hash = '#pair=ABCD-EFGH';
  act(() => { window.dispatchEvent(new Event('hashchange')); });
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(getUiToken()).toBe('a'.repeat(64));
  expect(screen.getByText('pairingOffer.fromManagement')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'tokenGate.pairing.neverExpires' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tokenGate.pairing.register' })); });
  expect(getUiToken()).toBe('azt.client.1.x');
  expect(isTokenNeverExpiring()).toBe(true);
  expect(reload).toHaveBeenCalled();
});

it('cannot be closed while the registration is on its way', async () => {
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  window.location.hash = '';
  render(<HotkeyProvider><PairingOffer /></HotkeyProvider>);
  window.location.hash = '#pair=ABCD-EFGH';
  act(() => { window.dispatchEvent(new Event('hashchange')); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tokenGate.pairing.register' })); });
  expect(screen.getByRole('button', { name: 'actions.cancel' })).toBeDisabled();
  await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); });
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  await act(async () => { answer(new Response(JSON.stringify({ token: 'azt.client.1.x' }), { status: 200 })); });
  expect(getUiToken()).toBe('azt.client.1.x');
});

it('does not register when this browser cannot keep the token', async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ token: 'azt.client.1.x' }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  render(<HotkeyProvider><PairingOffer /></HotkeyProvider>);
  window.location.hash = '#pair=ABCD-EFGH';
  act(() => { window.dispatchEvent(new Event('hashchange')); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tokenGate.pairing.register' })); });
  expect(fetch).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('tokenGate.pairing.cannotStore');
  vi.restoreAllMocks();
});

it('keeps the token it had when the device is registered but its token cannot be saved', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    return new Response(JSON.stringify({ token: 'azt.client.1.x' }), { status: 200 });
  }));
  window.location.hash = '';
  render(<HotkeyProvider><PairingOffer /></HotkeyProvider>);
  window.location.hash = '#pair=ABCD-EFGH';
  act(() => { window.dispatchEvent(new Event('hashchange')); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tokenGate.pairing.register' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('tokenGate.pairing.registeredNotStored');
  expect(getUiToken()).toBe('a'.repeat(64));
  expect(reload).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

it.each([{ kind: 'client' }, null])('does not speak of losing the UI token to a browser that does not hold it (%o)', (self) => {
  auth.self = self;
  window.location.hash = '';
  render(<HotkeyProvider><PairingOffer /></HotkeyProvider>);
  window.location.hash = '#pair=ABCD-EFGH';
  act(() => { window.dispatchEvent(new Event('hashchange')); });
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.queryByText('pairingOffer.fromManagement')).toBeNull();
});
