// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getUiToken, setUiToken } from './token';

const KEY = 'azito_ui_token';
const stored = (token: string, expiresAt = Date.now() + 60_000) => JSON.stringify({ token, expiresAt });
const otherTab = (oldValue: string | null, newValue: string | null) =>
  window.dispatchEvent(new StorageEvent('storage', { key: KEY, oldValue, newValue }));

const reload = vi.fn();
const changed = vi.fn();
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('location', { ...window.location, reload });
  window.addEventListener('azito:token-changed', changed);
});
afterEach(() => {
  window.removeEventListener('azito:token-changed', changed);
  reload.mockClear();
  changed.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a token changed in another tab', () => {
  it('reloads this one when the value is another', () => {
    otherTab(stored('ui'), stored('azt.client.1.x'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does nothing when only the expiry was moved', () => {
    otherTab(stored('ui', Date.now() + 1000), stored('ui', Date.now() + 90_000));
    expect(reload).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it('goes to the prompt, without reloading, when the token was removed', () => {
    otherTab(stored('ui'), null);
    expect(reload).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

/** Makes `setItem` fail for the given storages, as a full quota does. */
function refuseWrites(...storages: Storage[]): void {
  const write = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (storages.includes(this)) throw new DOMException('full', 'QuotaExceededError');
    write.call(this, key, value);
  });
}

describe('a token that cannot be saved where the old one is', () => {
  it('replaces the old one all the same', () => {
    setUiToken('old-ui-token');
    refuseWrites(localStorage);
    expect(setUiToken('azt.client.1.x')).toBe(true);
    expect(getUiToken()).toBe('azt.client.1.x');
    // The refresh of the expiry must not bring the old one back.
    expect(getUiToken(Date.now() + 2 * 60 * 60 * 1000)).toBe('azt.client.1.x');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('is reported as not saved when neither place takes it, leaving what was there', () => {
    setUiToken('old-ui-token');
    changed.mockClear();
    refuseWrites(localStorage, sessionStorage);
    expect(setUiToken('azt.client.1.x')).toBe(false);
    expect(getUiToken()).toBe('old-ui-token');
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('an expiry that cannot be moved on', () => {
  const later = () => Date.now() + 2 * 60 * 60 * 1000;

  it('leaves the entry the other tabs share', () => {
    setUiToken('ui');
    const shared = localStorage.getItem(KEY);
    refuseWrites(localStorage);
    expect(getUiToken(later())).toBe('ui');
    expect(localStorage.getItem(KEY)).toBe(shared);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('is moved on in this tab when the token is kept for this tab only', () => {
    refuseWrites(localStorage);
    setUiToken('ui');
    const before = sessionStorage.getItem(KEY);
    expect(getUiToken(later())).toBe('ui');
    expect(sessionStorage.getItem(KEY)).not.toBe(before);
  });
});
