// A local server's failure is put into words twice (the transport, then the client): what it says must survive both.
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
import { LocalTransport } from '../servers/transport/LocalTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { testLocalHost } from '../../shared/os/testing/testLocalHost';
import { TmuxClient } from './TmuxClient';
import { tmuxFailureReason } from './tmuxFailureReason';

const server = { name: 'local', type: 'local' } as ServerConfig;
const ref = { kind: 'tmux', workspace: 'main', window: 'it' } as const;

async function withTmuxSaying<T>(stderr: string, use: (client: TmuxClient) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'azito-mux-absence-'));
  try {
    const bin = join(dir, 'tmux');
    await writeFile(bin, `#!/bin/sh\necho "${stderr}" >&2\nexit 1\n`);
    await chmod(bin, 0o700);
    const transport = new LocalTransport({ bin, baseArgs: [] }, 'http://hub', testLocalHost(), new TaskTempFiles('/tmp', 'linux'), { platform: 'linux', arch: 'x64' });
    return await use(new TmuxClient({ getTransport: () => transport } as unknown as TransportFactory, '', '', '', '', ''));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe.skipIf(process.platform === 'win32')('a target that is not there, on a local server', () => {
  it.each(['window not found: it', 'session not found: main', "can't find window: it", 'no such session: main'])('is told from %s', async (stderr) => {
    await withTmuxSaying(stderr, async (client) => {
      expect(await client.windowExists(server, ref)).toBe(false);
      expect(await client.checkPaneLiveness(server, 'main:it')).toEqual({ alive: false, verified: true });
    });
  });
});

describe('tmuxFailureReason', () => {
  it.each([
    'timed out', 'command not found', 'permission denied', 'connection refused', 'no server running on tmux socket (no such socket file)',
    'no server running on tmux socket', "can't find target", 'target not found (gone)', 'no such session', 'duplicate session', 'target not found',
  ])('says the same again of its own %s', (reason) => {
    expect(tmuxFailureReason(`tmux list-panes failed: ${reason}`, 1)).toBe(reason);
  });
});
