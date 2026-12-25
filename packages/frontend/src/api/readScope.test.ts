// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../i18n';
import { api, apiWithStatus, fetchBlob } from './client';
import { CLIENT_REFUSED_EVENT, ClientRefusedError } from './operatorRequired';
import { setReadableRoutes } from './readScope';
import { getUiToken, setUiToken } from './token';

const fetch = vi.fn(async (_url: string) => new Response('[]', { status: 200 }));
const announced = vi.fn();

beforeEach(() => {
  setUiToken(`azt.client.3.${'a'.repeat(64)}`);
  vi.stubGlobal('fetch', fetch);
  window.addEventListener(CLIENT_REFUSED_EVENT, announced);
  setReadableRoutes(['/api/tasks', '/api/tasks/:id', '/api/servers/:name/status']);
});
afterEach(() => {
  setReadableRoutes(null);
  window.removeEventListener(CLIENT_REFUSED_EVENT, announced);
  fetch.mockClear();
  announced.mockClear();
  vi.unstubAllGlobals();
});

it('sends only what the device may read, and WebSocket ticket requests', async () => {
  await api('/tasks?project_id=1');
  await api('/tasks/5');
  await api('/servers/local/status');
  await apiWithStatus('/ws-ticket', { method: 'POST' });
  expect(fetch).toHaveBeenCalledTimes(4);
});

it.each(['/browser/status?server=local', '/system/update/status', '/agents', '/tasks/5/logs'])('does not send %s', async (path) => {
  await expect(api(path)).rejects.toBeInstanceOf(ClientRefusedError);
  await expect(fetchBlob(path)).rejects.toBeInstanceOf(ClientRefusedError);
  expect(fetch).not.toHaveBeenCalled();
  expect(announced).not.toHaveBeenCalled();
});

it('says so for a change, without sending it, and keeps the token', async () => {
  await expect(api('/tasks', { method: 'POST' })).rejects.toBeInstanceOf(ClientRefusedError);
  expect(fetch).not.toHaveBeenCalled();
  expect(announced).toHaveBeenCalledTimes(1);
  expect(getUiToken()).toContain('azt.client.3.');
});
