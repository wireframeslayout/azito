// What goes wrong while a message is sent is one of three things: the hub is stopping (nothing is written), a machine is
// out of reach (the message is kept), or it failed (the turn says so).
import { AgentFileOpOutdatedError } from '../servers/transport/agentFileOpsProtocol';
import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../shared/keyedMutex';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { SessionError } from './Session';
import { SessionDelivery, type SessionDeliveryDeps } from './SessionDelivery';
import { SessionRunners, type SessionRunnersDeps } from './SessionRunners';
import { SessionHandoff, type SessionHandoffDeps } from './SessionHandoff';
import { StartLocationPolicy } from './StartLocationPolicy';
import { HubStoppingError } from './stopGate';

const session = { id: 1, harness: 'claude', generation: 1, problem: null, model: null, effort: null, permissionMode: 'default', harnessSessionId: 'h', configDir: null, cwd: '/p', seenConversations: [] } as never;
const unreachable = () => new AgentUnreachableError('box', 'network_error' as never);

function delivery(thrown: Error) {
  const finish = vi.fn();
  const changed = vi.fn();
  const deps = {
    runners: { ensure: async () => { throw thrown; }, assertNotBlocked: () => {} },
    turns: { command: () => ({ id: 'c', state: 'sent', body: 'hi' }), markSent: () => {}, finish },
    mutex: new KeyedMutex(), changed, warn: () => {},
  } as unknown as SessionDeliveryDeps;
  return { delivery: new SessionDelivery(deps), finish, changed };
}

describe('a message that could not be sent', () => {
  it.each([
    ['the hub is stopping', () => new HubStoppingError()],
    ['the agent is out of reach', unreachable],
    ['the server is out of reach', () => new SessionError(409, 'server_unreachable', 'box cannot be reached')],
  ])('is left as it is when %s, however often', async (_name, thrown) => {
    const t = delivery(thrown());
    for (let i = 0; i < 6; i += 1) await t.delivery.deliver(session, 'c');
    expect(t.finish).not.toHaveBeenCalled();
    expect(t.changed).not.toHaveBeenCalled();
  });

  it('fails when it failed', async () => {
    const t = delivery(new SessionError(502, 'start_failed', 'no claude'));
    await expect(t.delivery.deliver(session, 'c')).rejects.toThrow('no claude');
    expect(t.finish).toHaveBeenCalledWith('c', 'failed', 'no claude');
  });
});

function launching(thrown: Error) {
  const runnerEnded = vi.fn();
  const deps = {
    maxChatsOf: () => 1,
    host: { launch: async () => { throw thrown; } },
    sessions: { nextRunnerInstance: () => 2 },
    requests: { forgetLaunches: () => {} },
    turns: { cursor: () => 0 },
    tools: { grant: () => null, runnerEnded },
    claudeEnv: () => ({}),
    blocked: () => null, warn: () => {},
  } as unknown as SessionRunnersDeps;
  const runners = new SessionRunners(deps) as unknown as { launch(server: unknown, current: unknown, resume: boolean): Promise<number> };
  return { launch: () => runners.launch({ type: 'agent' }, session, false), runnerEnded };
}

describe('a runner that could not be started', () => {
  it('is not called a failed start when the agent is out of reach', async () => {
    await expect(launching(unreachable()).launch()).rejects.toBeInstanceOf(AgentUnreachableError);
  });

  it('writes nothing about it when the hub is stopping', async () => {
    const t = launching(new HubStoppingError());
    await expect(t.launch()).rejects.toBeInstanceOf(HubStoppingError);
    expect(t.runnerEnded).not.toHaveBeenCalled();
  });
});

describe('a CLI window being opened while the hub stops', () => {
  it('is left to the next start: the conversation stays the CLI\'s', async () => {
    const setOwner = vi.fn();
    const setWindowState = vi.fn();
    const deps = {
      sessions: { find: () => session, setOwner, markSeen: () => {}, setWindow: () => {}, setWindowState },
      conversationExists: async () => false,
      runners: { assertNotBlocked: () => {} },
      terminal: { open: async () => { throw new HubStoppingError(); } },
      changed: () => {}, warn: () => {},
    } as unknown as SessionHandoffDeps;
    const handoff = new SessionHandoff(deps) as unknown as { open(id: number, server: unknown): Promise<unknown> };
    await expect(handoff.open(1, { type: 'local' })).rejects.toBeInstanceOf(HubStoppingError);
    expect(setOwner).toHaveBeenCalledTimes(1);
    // Only what was written before the stop: the mark stays for the next start to settle.
    expect(setWindowState.mock.calls).toEqual([[1, 'cli_opening']]);
  });
});

describe('a project folder on an agent that is out of reach', () => {
  it('is told as that, not as a folder that cannot be opened', async () => {
    const locations = new StartLocationPolicy({
      serverRepo: { findByName: () => ({ name: 'box', isolationIntent: false }) },
      projectServerRepo: { find: () => ({ workingDirectory: '/p' }) },
      transportFactory: { getTransport: () => ({ files: () => ({ realpath: async () => { throw unreachable(); } }) }) },
    } as never);
    await expect(locations.resolve(1, 'box', null)).rejects.toBeInstanceOf(AgentUnreachableError);
  });
});

describe('a project folder on an agent from before its file operations', () => {
  it('is told as an agent to update, not as a folder that cannot be opened', async () => {
    const locations = new StartLocationPolicy({
      serverRepo: { findByName: () => ({ name: 'box', isolationIntent: false }) },
      projectServerRepo: { find: () => ({ workingDirectory: '/p' }) },
      transportFactory: { getTransport: () => ({ files: () => ({ realpath: async () => { throw new AgentFileOpOutdatedError('box', 'realpath'); } }) }) },
    } as never);
    await expect(locations.resolve(1, 'box', null)).rejects.toMatchObject({ status: 409, code: 'agent_outdated' });
  });
});
