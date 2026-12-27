import { describe, expect, it, vi } from 'vitest';
import { TmuxClient } from './TmuxClient';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';

function setUp(code = 0) {
  const calls: string[][] = [];
  const execMux = vi.fn(async (req: { args: string[] }) => {
    calls.push(req.args);
    return { stdout: '', stderr: '', code: req.args[0].startsWith('new-') ? code : 0 };
  });
  const factory = { getTransport: () => ({ execMux }) } as unknown as TransportFactory;
  const client = new TmuxClient(factory, '', '', 'http://127.0.0.1:3001', 'wh-tok', '');
  const hooks = () => calls.filter((c) => c[0] === 'set-hook').map((c) => c[2].replace(/\[\d+\]$/, ''));
  return { client, calls, hooks };
}
const local = { name: 'local', type: 'local' } as ServerConfig;

describe('a window AZITO makes', () => {
  it.each([
    ['a new session', (client: TmuxClient) => client.createSession(local, 's', { windowName: 'w', exactName: true })],
    ['a new window', (client: TmuxClient) => client.createWindow(local, 's', 'w', { exactName: true })],
  ])('numbers its panes from 1 in %s', async (_name, make) => {
    const { client, calls } = setUp();
    await make(client);
    expect(calls).toContainEqual(['set-window-option', '-t', 's:w', 'pane-base-index', '1']);
  });

  it('puts the change hooks on the tmux server its session started', async () => {
    const { client, hooks } = setUp();
    await client.createSession(local, 's');
    expect(hooks()).toEqual(expect.arrayContaining(['window-linked', 'window-unlinked', 'after-rename-window', 'session-closed']));
  });

  it.each([['the session was not made', local, 1], ['the server is not this machine', { name: 'far', type: 'ssh' } as unknown as ServerConfig, 0]])(
    'installs no hooks when %s', async (_name, server, code) => {
      const { client, hooks } = setUp(code);
      await client.createSession(server, 's');
      expect(hooks()).toEqual([]);
    });
});

// An agent answers a tmux command that failed with its exit code: nothing is to be done to what has the name already.
describe('a window that could not be made', () => {
  it.each([
    ['a session', (client: TmuxClient) => client.createSession(local, 's', { windowName: 'w', exactName: true })],
    ['a window', (client: TmuxClient) => client.createWindow(local, 's', 'w', { exactName: true })],
  ])('changes no window when %s was refused', async (_name, make) => {
    const { client, calls } = setUp(1);
    await make(client);
    expect(calls.map((c) => c[0])).toEqual([expect.stringMatching(/^new-/)]);
  });
});
