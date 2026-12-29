import { describe, expect, it } from 'vitest';
import { AgentRunnerHost, type RunnerAgent } from './AgentRunnerHost';
import { logoutEndsRunners } from '../../../agent/linger';

const host = (answer: RunnerAgent['runnerCall']) => new AgentRunnerHost({
  serverName: 'box', hubId: '00000000-0000-4000-8000-000000000000', dbGeneration: 2,
  timing: { idleMs: 1, hublessMs: 1, hublessWorkMs: 120_000, maxOutputBytes: 1 }, conversationIds: () => ['c'],
  agent: { runnerCall: answer, connectRunnerRelay: async () => { throw new Error('not reached'); } },
});

describe('AgentRunnerHost', () => {
  it('says an agent without the routes is too old, never that nothing runs', async () => {
    await expect(host(async () => ({ status: 404, body: {} })).isRunning(1)).rejects.toMatchObject({ code: 'agent_outdated' });
  });

  it('rejects when the agent cannot be reached or cannot look', async () => {
    await expect(host(async () => { throw new Error('unreachable'); }).isRunning(1)).rejects.toThrow('unreachable');
    await expect(host(async () => ({ status: 500, body: { error: 'no process list' } })).whatRuns(1)).rejects.toThrow('no process list');
  });

  it('keeps the refusal of the agent for the user', async () => {
    const refused = host(async () => ({ status: 502, body: { error: 'Run `loginctl enable-linger`', code: 'start_failed' } }));
    await expect(refused.launch({} as never)).rejects.toMatchObject({ status: 502, code: 'start_failed', message: 'Run `loginctl enable-linger`' });
  });

  it('never answers that nothing else has the conversation open when it could not look', async () => {
    await expect(host(async () => ({ status: 404, body: {} })).openElsewhere(1)).rejects.toMatchObject({ code: 'agent_outdated' });
    await expect(host(async () => ({ status: 500, body: { error: 'no process list' } })).openElsewhere(1)).rejects.toThrow('no process list');
    await expect(host(async () => { throw new Error('unreachable'); }).openElsewhere(1)).rejects.toThrow('unreachable');
  });

  it('says why nothing can be started there, before anything is', async () => {
    const refused = host(async (op) => {
      expect(op).toBe('ready');
      return { status: 409, body: { error: 'Run `loginctl enable-linger`', code: 'linger_required' } };
    });
    await expect(refused.assertReady()).rejects.toMatchObject({ status: 409, code: 'linger_required' });
  });
});

describe('lingering', () => {
  const service = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/azito-agent.service';

  it('refuses a user service without it, and when it cannot be told', async () => {
    expect(await logoutEndsRunners({ cgroup: service, linger: async () => 'no' })).toContain('enable-linger');
    expect(await logoutEndsRunners({ cgroup: service, linger: async () => { throw new Error('no loginctl'); } })).toContain('enable-linger');
  });

  it('asks nothing of a user service with it, or of an agent that is no user service', async () => {
    expect(await logoutEndsRunners({ cgroup: service, linger: async () => 'yes' })).toBeNull();
    expect(await logoutEndsRunners({ cgroup: '0::/user.slice/user-1000.slice/session-2.scope', linger: async () => 'no' })).toBeNull();
  });
});
