import { describe, expect, it, vi } from 'vitest';
import { TmuxClient } from './TmuxClient';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';

const agent = { name: 'remote', type: 'agent', defaultMux: 'tmux', muxRuntime: 'system' } as ServerConfig;

describe('the folder of a new window on an agent server', () => {
  it('goes to the agent as an argument of the tmux command', async () => {
    const execMux = vi.fn(async (_req: { args: string[] }) => ({ stdout: '', stderr: '', code: 0 }));
    const factory = { getTransport: () => ({ execMux }), hostProfileFor: () => ({ platform: 'linux', arch: 'x64' }) } as unknown as TransportFactory;
    const client = new TmuxClient(factory, 'http://127.0.0.1:1', '', 'http://127.0.0.1:1', 'wh', '');
    await client.openWindow(agent, 'p', undefined, { cwd: "/srv/it's #{x};" });
    const args = execMux.mock.calls.map(([req]) => req.args).find((a) => a[0] === 'new-window')!;
    expect(args[args.indexOf('-c') + 1]).toBe("/srv/it's ##{x}\\;");
  });
});
