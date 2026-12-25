// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useStartFolders } from './useStartFolders';

const SERVERS = [{ name: 'box', type: 'agent' }, { name: 'local', type: 'local' }, { name: 'ssh', type: 'ssh' }];
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: SERVERS }) }));

afterEach(() => vi.unstubAllGlobals());

it('offers the hub and agent servers with a folder, the hub first, and says why one cannot be used', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/projects/1/servers')) {
      return new Response(JSON.stringify(['box', 'ssh', 'local'].map((serverName) => ({ serverName, workingDirectory: '/p' }))), { status: 200 });
    }
    return url.includes('serverName=box')
      ? new Response('{"error":"old","code":"agent_outdated"}', { status: 409 })
      : new Response('[{"cwd":"/p","branch":null,"isProjectFolder":true}]', { status: 200 });
  }));
  const view = renderHook((server: string) => useStartFolders(1, server), { initialProps: '' });
  await waitFor(() => expect(view.result.current.folders).toHaveLength(1));
  expect(view.result.current.servers.map((row) => row.serverName)).toEqual(['local', 'box']);
  view.rerender('box');
  await waitFor(() => expect(view.result.current.refusal).toMatchObject({ code: 'agent_outdated' }));
  expect(view.result.current.folders).toEqual([]);
});
