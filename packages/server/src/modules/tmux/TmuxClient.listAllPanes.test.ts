import { describe, it, expect, vi } from 'vitest';
import { TmuxClient } from './TmuxClient';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';

const srv: ServerConfig = { name: 'local', type: 'local' } as ServerConfig;

function makeClient(execMux: (args: string[]) => Promise<{ stdout: string; stderr: string; code: number }>): TmuxClient {
  const factory = {
    getTransport: () => ({ execMux: vi.fn(execMux) }),
  } as unknown as TransportFactory;
  return new TmuxClient(factory, 'http://localhost:3001', '', 'http://127.0.0.1:3001', 'wh-tok', '');
}

describe('TmuxClient.listAllPanes', () => {
  it('parses pane rows into TmuxPaneInfo', async () => {
    const client = makeClient(async () => ({
      stdout: '%1|||main|||0|||w1|||0|||/home/user/proj|||claude\n%2|||main|||1|||w2|||0|||/home/user/other|||bash\n',
      stderr: '',
      code: 0,
    }));
    await expect(client.listAllPanes(srv)).resolves.toEqual([
      { paneId: '%1', sessionName: 'main', windowIndex: 0, windowName: 'w1', paneIndex: 0, currentPath: '/home/user/proj', currentCommand: 'claude' },
      { paneId: '%2', sessionName: 'main', windowIndex: 1, windowName: 'w2', paneIndex: 0, currentPath: '/home/user/other', currentCommand: 'bash' },
    ]);
  });

  it('excludes _azito_-prefixed linked sessions', async () => {
    const client = makeClient(async () => ({
      stdout: '%1|||main|||0|||w1|||0|||/home/user/proj|||claude\n%2|||_azito_abc123|||0|||w1|||0|||/home/user/proj|||claude\n',
      stderr: '',
      code: 0,
    }));
    const panes = await client.listAllPanes(srv);
    expect(panes).toHaveLength(1);
    expect(panes[0].sessionName).toBe('main');
  });

  it('returns an empty list when no tmux server is running', async () => {
    const client = makeClient(async () => { throw new Error('no server running on ...'); });
    await expect(client.listAllPanes(srv)).resolves.toEqual([]);
  });

  // As after a restart of the machine: the same judgement as "is the window there".
  it.each(['listSessions', 'listAllPanes'] as const)('%s is empty where the socket is not there yet', async (method) => {
    const client = makeClient(async () => { throw new Error('error connecting to /tmp/tmux-1000/default (No such file or directory)'); });
    await expect(client[method](srv)).resolves.toEqual([]);
  });

  it('returns an empty session list when no tmux server is running', async () => {
    const client = makeClient(async () => { throw new Error('no server running on /tmp/tmux-1000/default'); });
    await expect(client.listSessions(srv)).resolves.toEqual([]);
  });

  it('rethrows other errors without their raw text', async () => {
    const client = makeClient(async () => { throw new Error('some other tmux failure TOKEN=secret'); });
    await expect(client.listAllPanes(srv)).rejects.toThrow('tmux list-panes failed: execution failed');
  });
});
