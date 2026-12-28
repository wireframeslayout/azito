// From the first look at a server's conversations to the removal of their files, nothing else gets at them.
import { describe, expect, it } from 'vitest';
import type { ServerConfig } from '../servers/Server';
import { ServerConversations } from './ServerConversations';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';

const server = { name: 'box', type: 'agent' } as ServerConfig;

describe('ServerConversations.release', () => {
  it('holds every conversation while it looks, ends and removes', async () => {
    const held = new Set<number>();
    const seen: string[] = [];
    const note = (step: string) => async () => { seen.push(`${step}:${[...held].join(',')}`); };
    let running = true;
    const conversations = new ServerConversations({
      sessions: { list: () => [1, 2].map((id) => ({ id, serverName: 'box', runnerInstance: 1 })) as never, find: () => null },
      turns: { unfinished: () => [] },
      requests: { hasWaiting: () => false }, log: () => {},
      storedOn: async () => [],
      released: () => {},
      ifFree: async (id, work) => {
        held.add(id);
        try { return await work(); } finally { held.delete(id); }
      },
      hostOf: () => ({
        whatRuns: async () => { await note('look')(); return null; },
        probe: async () => null,
        stop: note('stop'),
        isRunning: async () => { const was = running; running = false; return was; },
        remove: note('remove'),
      }),
    });
    await expect(conversations.release(server)).resolves.toEqual([]);
    expect(seen).toEqual(['look:1,2', 'look:1,2', 'stop:1,2', 'remove:1,2', 'stop:1,2', 'remove:1,2']);
  });

  it('does not count a server it cannot reach as cleared when it has to be reached', async () => {
    const out = new AgentUnreachableError('box', 'network_error' as never);
    const conversations = new ServerConversations({
      sessions: { list: () => [{ id: 1, serverName: 'box', runnerInstance: 1 }] as never, find: () => null },
      turns: { unfinished: () => [] },
      requests: { hasWaiting: () => false }, log: () => {},
      storedOn: async () => { throw out; },
      released: () => {},
      ifFree: async (_id, work) => work(),
      hostOf: () => ({
        whatRuns: async () => { throw out; }, probe: async () => null, stop: async () => { throw out; },
        isRunning: async () => { throw out; }, remove: async () => {},
      }),
    });
    await expect(conversations.release(server)).resolves.toEqual([]);
    await expect(conversations.release(server, { mustReach: true })).rejects.toBe(out);
  });
});
