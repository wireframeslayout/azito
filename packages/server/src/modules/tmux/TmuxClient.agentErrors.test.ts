import { describe, expect, it } from 'vitest';
import { TmuxClient } from './TmuxClient';
import { resolveKillOutcome } from './killOutcome';
import { execResultError } from '../windows/windowPaneOps';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';

const server = { name: 'agent', type: 'agent' } as ServerConfig;
function client(stderr: string): TmuxClient {
  const factory = { getTransport: () => ({ execMux: async () => ({ code: 1, stdout: '', stderr }) }) } as unknown as TransportFactory;
  return new TmuxClient(factory, '', '', '', '', '');
}

describe('agent tmux error classification', () => {
  it.each([
    ['error connecting to /tmp/tmux/default (No such file or directory)', 404],
    ['no such session: missing', 404],
    ["can't find pane: %1", 500],
    ['pane not found: %1', 404],
  ])('preserves the HTTP status for %s', async (stderr, status) => {
    const result = await client(stderr).renameWindow(server, 'main:1', 'new');
    expect(execResultError(result)?.status).toBe(status);
  });
  it('does not treat a missing socket as confirmed absence for kill or liveness', async () => {
    const tmux = client('error connecting to /tmp/tmux/default (No such file or directory)');
    const kill = await resolveKillOutcome(tmux.killSession(server, 'missing'));
    expect(kill.success).toBe(false);
    expect(kill.alreadyGone).toBe(false);
    expect(await tmux.checkPaneLiveness(server, 'missing:1')).toEqual({ alive: false, verified: false });
  });

  it.each([
    "can't find window: it",
    'no such session: main',
    'no server running on /tmp/tmux/default',
    'error connecting to /tmp/tmux/default (No such file or directory)',
  ])('says a window is not there when the agent answers %s', async (stderr) => {
    expect(await client(stderr).windowExists(server, { kind: 'tmux', workspace: 'main', window: 'it' })).toBe(false);
  });
  it('does not say a window is gone when tmux could not be asked', async () => {
    await expect(client('command timed out').windowExists(server, { kind: 'tmux', workspace: 'main', window: 'it' })).rejects.toThrow('timed out');
  });
  it('rejects what was lost without a word: keys, the listings and the layout', async () => {
    const tmux = client('permission denied');
    const ref = { kind: 'tmux', workspace: 'main', window: 'it' } as const;
    await expect(tmux.sendLiteralText(server, 'main:it', 'text')).rejects.toThrow('send-keys failed');
    await expect(tmux.sendKeysToHandle(server, '%1' as never, ['Enter'])).rejects.toThrow('send-keys failed');
    await expect(tmux.listSessions(server)).rejects.toThrow('permission denied');
    await expect(tmux.listAllPanes(server)).rejects.toThrow('list-panes failed');
    await expect(tmux.captureLayout(server, ref)).rejects.toThrow('display-message failed');
  });
  it('lists nothing on an agent where no tmux server has started', async () => {
    expect(await client('error connecting to /tmp/tmux/default (No such file or directory)').listSessions(server)).toEqual([]);
  });
  const itWindow = { kind: 'tmux', workspace: 'main', window: 'it' } as const;
  // tmux 1.8 words it this way.
  it.each(['window not found: it', 'session not found: main', 'pane not found: %1'])('says a window is not there for the older %s, answered or thrown', async (stderr) => {
    expect(await client(stderr).windowExists(server, itWindow)).toBe(false);
    const thrown = new TmuxClient({ getTransport: () => ({ execMux: async () => { throw new Error(stderr); } }) } as unknown as TransportFactory, '', '', '', '', '');
    expect(await thrown.windowExists(server, itWindow)).toBe(false);
    expect((await thrown.checkPaneLiveness(server, 'main:it')).verified).toBe(true);
  });
  it.each(['failed to connect to server', 'config not found: x', 'sh: tmux: command not found'])('cannot tell from %s', async (stderr) => {
    await expect(client(stderr).windowExists(server, itWindow)).rejects.toThrow('list-panes failed');
  });
  it('lists no panes on an agent where no tmux server has started', async () => {
    expect(await client('error connecting to /tmp/tmux/default (No such file or directory)').listAllPanes(server)).toEqual([]);
  });
  it.each(['zoomPane', 'unzoomPane'] as const)('%s answers the failure of the look it makes first', async (method) => {
    expect((await client('permission denied')[method](server, 'main:it')).code).toBe(1);
  });
});
