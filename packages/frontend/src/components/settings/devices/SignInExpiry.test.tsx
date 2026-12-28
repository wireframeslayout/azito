// @vitest-environment jsdom
// Rendered directly: `render` runs the effects inside `act`, so the subscription is in place when it returns. Under
// DevicesSection the switch appears after a request, and `findByRole` can return before the component has subscribed.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getUiToken, isTokenNeverExpiring, NEVER_EXPIRES, setUiToken } from '../../../api/token';
import SignInExpiry from './SignInExpiry';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const DEVICE_TOKEN = 'azt.client.3.x';

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => vi.restoreAllMocks());

function renderToggle(): HTMLElement {
  render(<SignInExpiry />);
  return screen.getByRole('checkbox', { name: 'devices.expiry.label' });
}

const otherTab = (expiresAt: number) => act(() => {
  localStorage.setItem('azito_ui_token', JSON.stringify({ token: DEVICE_TOKEN, expiresAt }));
  window.dispatchEvent(new StorageEvent('storage', { key: 'azito_ui_token' }));
});

/** localStorage refuses, sessionStorage takes it. */
function refuseLocalStorage() {
  const write = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (this === localStorage) throw new DOMException('full', 'QuotaExceededError');
    write.call(this, key, value);
  });
}

it('switches the expiry both ways', () => {
  setUiToken(DEVICE_TOKEN);
  const toggle = renderToggle();
  expect(toggle).not.toBeChecked();
  expect(toggle).toHaveAccessibleDescription('devices.expiry.standard');
  fireEvent.click(toggle);
  expect(toggle).toBeChecked();
  expect(toggle).toHaveAccessibleDescription('devices.expiry.never');
  expect(isTokenNeverExpiring()).toBe(true);
  fireEvent.click(toggle);
  expect(toggle).not.toBeChecked();
  expect(isTokenNeverExpiring()).toBe(false);
});

it('follows an expiry switched in another tab', () => {
  setUiToken(DEVICE_TOKEN);
  const toggle = renderToggle();
  otherTab(NEVER_EXPIRES);
  expect(toggle).toBeChecked();
  otherTab(Date.now() + 60_000);
  expect(toggle).not.toBeChecked();
});

it('does not claim no expiry when the token is only kept for this tab, and says why', () => {
  refuseLocalStorage();
  setUiToken(DEVICE_TOKEN);
  const toggle = renderToggle();
  fireEvent.click(toggle);
  expect(screen.getByRole('alert')).toHaveTextContent('devices.expiry.failed');
  expect(toggle).not.toBeChecked();
  expect(getUiToken()).toBe(DEVICE_TOKEN);
});

it('drops the failure once another tab has made the change that was asked for', () => {
  setUiToken(DEVICE_TOKEN);
  const toggle = renderToggle();
  const refuse = refuseLocalStorage();
  fireEvent.click(toggle);
  refuse.mockRestore();
  expect(screen.getByRole('alert')).toBeInTheDocument();
  otherTab(NEVER_EXPIRES);
  expect(toggle).toBeChecked();
  expect(screen.queryByRole('alert')).toBeNull();
  // The old failure stays gone when the value goes back.
  otherTab(Date.now() + 60_000);
  expect(toggle).not.toBeChecked();
  expect(screen.queryByRole('alert')).toBeNull();
});
