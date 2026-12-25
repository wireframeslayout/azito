// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PairingOffer from './PairingOffer';
import { HotkeyProvider } from '../hooks/useHotkeys';
import { getUiToken, setUiToken } from '../api/token';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const reload = vi.fn();
beforeEach(() => {
  localStorage.clear();
  setUiToken('a'.repeat(64));
  vi.stubGlobal('location', { ...window.location, hash: '', reload });
});
afterEach(() => vi.unstubAllGlobals());

it('asks a signed-in browser before it becomes the new device, then reloads with the device token', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ token: 'azt.client.1.x' }), { status: 200 })));
  render(<HotkeyProvider><PairingOffer /></HotkeyProvider>);
  expect(screen.queryByRole('dialog')).toBeNull();
  // A pairing address opened in the same tab only changes the fragment.
  window.location.hash = '#pair=ABCD-EFGH';
  act(() => { window.dispatchEvent(new Event('hashchange')); });
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(getUiToken()).toBe('a'.repeat(64));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'tokenGate.pairing.register' })); });
  expect(getUiToken()).toBe('azt.client.1.x');
  expect(reload).toHaveBeenCalled();
});
