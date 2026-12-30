// From the first look at a server's conversations to the removal of their files, nothing else gets at them.
import { describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../servers/Server';
import { ServerConversations } from './ServerConversations';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { SessionError } from './Session';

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
      requests: { hasWaiting: () => false }, unseen: {} as never, log: () => {},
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
      requests: { hasWaiting: () => false }, unseen: {} as never, log: () => {},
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

  /** 1: a CLI has it, of a harness this version has no CLI for, and nothing of it is left. 2: another one. */
  const withUnseenCli = (other: { unfinished?: boolean; open?: boolean }) => {
    const handBack = vi.fn();
    const conversations = new ServerConversations({
      sessions: {
        list: () => [{ id: 1, serverName: 'box', owner: 'cli' }, { id: 2, serverName: 'box', runnerInstance: 1 }] as never,
        find: (id: number) => (id === 1 ? { id, owner: 'cli', harness: 'other' } : null) as never,
      },
      turns: { unfinished: (id: number) => (id === 2 && other.unfinished ? [{}] as never : []) },
      requests: { hasWaiting: () => false }, log: () => {},
      storedOn: async () => [],
      released: () => {},
      ifFree: async (_id, work) => work(),
      unseen: {
        assertNothingLeft: async () => { if (other.open) throw new SessionError(409, 'cli_window_open', 'its window is there'); },
        handBack,
      },
      hostOf: () => ({ whatRuns: async () => null, probe: async () => null, stop: async () => {}, isRunning: async () => false, remove: async () => {} }),
    });
    return { conversations, handBack };
  };

  it('takes back what a CLI it cannot reach left nothing of', async () => {
    const { conversations, handBack } = withUnseenCli({});
    await expect(conversations.release(server)).resolves.toEqual([]);
    expect(handBack).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('takes nothing back where another conversation stops the removal', async () => {
    const { conversations, handBack } = withUnseenCli({ unfinished: true });
    await expect(conversations.release(server)).resolves.toEqual([expect.stringContaining('conversation 2')]);
    expect(handBack).not.toHaveBeenCalled();
  });

  it('is stopped by such a CLI while its window may be there', async () => {
    const { conversations, handBack } = withUnseenCli({ open: true });
    await expect(conversations.release(server)).resolves.toEqual([expect.stringContaining('its window is there')]);
    expect(handBack).not.toHaveBeenCalled();
  });
});
