// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../i18n';
import { api, apiWithStatus } from './client';
import { CLIENT_REFUSED_EVENT, ClientRefusedError } from './operatorRequired';
import { getUiToken, setUiToken } from './token';

const CLIENT_TOKEN = `azt.client.3.${'a'.repeat(64)}`;
const announced = vi.fn();

beforeEach(() => {
  localStorage.clear();
  setUiToken(CLIENT_TOKEN);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'operator_required', operation: 'x' }), { status: 403 })));
  window.addEventListener(CLIENT_REFUSED_EVENT, announced);
});
afterEach(() => {
  window.removeEventListener(CLIENT_REFUSED_EVENT, announced);
  announced.mockClear();
  vi.unstubAllGlobals();
});

it('keeps the token of a registered device and says why a change was refused', async () => {
  await expect(api('/x', { method: 'POST' })).rejects.toBeInstanceOf(ClientRefusedError);
  await expect(apiWithStatus('/x', { method: 'DELETE' })).rejects.toBeInstanceOf(ClientRefusedError);
  expect(getUiToken()).toBe(CLIENT_TOKEN);
  expect(announced).toHaveBeenCalledTimes(2);
});

it('does not announce a refused read: the view that asked shows it', async () => {
  await expect(api('/x')).rejects.toBeInstanceOf(ClientRefusedError);
  expect(announced).not.toHaveBeenCalled();
  expect(getUiToken()).toBe(CLIENT_TOKEN);
});
