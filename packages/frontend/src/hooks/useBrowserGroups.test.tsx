import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useBrowserGroups } from './useBrowserGroups';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: () => {} }));

it('keeps the reason a server answered with, instead of showing it as having no browser', async () => {
  mocks.api.mockImplementation(async (path: string) => (path.includes('remote')
    ? { code: 'agent_outdated', error: 'The agent is too old.' }
    : { running: true, clientCount: 0, pages: [{ id: 't1', group: 'g1', clientCount: 0, url: null }] }));

  const view = renderHook(() => useBrowserGroups(['local', 'remote']));
  await waitFor(() => expect(view.result.current.loaded).toBe(true));

  expect(view.result.current.errors).toEqual({ remote: 'The agent is too old.' });
  expect(Object.keys(view.result.current.groups)).toEqual(['local']);
});
