// On a real tmux: a session refused for its name leaves the window that has the name as it was.
import { execFileSync, spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { TmuxClient } from './TmuxClient';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { useIsolatedTmux } from '../../test/isolatedTmux';

const SERVER = { name: 'far', type: 'agent', defaultMux: 'tmux', muxRuntime: 'system' } as ServerConfig;

describe.skipIf(process.platform === 'win32')('a session that could not be made', () => {
  useIsolatedTmux();
  const tmux = (...args: string[]): string => execFileSync('tmux', args, { encoding: 'utf8' }).trim();
  // As an agent server answers: a tmux command that failed comes back with its exit code (a local one throws).
  const execMux = async ({ args }: { args: string[] }) => {
    const ran = spawnSync('tmux', args, { encoding: 'utf8' });
    return { stdout: ran.stdout, stderr: ran.stderr, code: ran.status ?? 1 };
  };
  const client = new TmuxClient({ getTransport: () => ({ execMux }) } as unknown as TransportFactory, 'http://127.0.0.1:1', '', 'http://127.0.0.1:1', 'wh-tok', '');
  it('leaves the numbering of the window with that name', async () => {
    tmux('new-session', '-d', '-s', 'mine', '-n', 'own');
    tmux('set-window-option', '-t', 'mine:own', 'pane-base-index', '0');
    const { result } = await client.createSession(SERVER, 'mine', { windowName: 'own', exactName: true });
    expect(result.code).not.toBe(0);
    expect(tmux('show-window-options', '-v', '-t', 'mine:own', 'pane-base-index')).toBe('0');
  });
});
