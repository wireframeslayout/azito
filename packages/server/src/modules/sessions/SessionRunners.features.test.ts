import { describe, expect, it, vi } from 'vitest';
import { SessionRunners, type SessionRunnersDeps } from './SessionRunners';

async function attachWith(welcome: Record<string, unknown>) {
  let connected!: () => void;
  const link = { close: vi.fn(), ack: vi.fn(), respond: vi.fn() };
  const session = { id: 1, generation: 1, runnerInstance: 1, updatedAt: '2026-01-01 00:00:00', problem: null, serverName: 'local' };
  const deps = {
    maxChatsOf: () => 1,
    host: {
      connect: () => new Promise((resolve) => {
        connected = () => resolve({ link, welcome: { work: {}, launchSignature: '', openRequests: [], ...welcome } });
      }),
    },
    sessions: { find: () => session },
    turns: { cursor: () => 0, unfinished: () => [] },
    requests: { unsent: () => [] },
    tools: { runnerAlive: vi.fn() },
    machineOf: () => 'box',
    blocked: () => null,
    warn: () => {},
  } as unknown as SessionRunnersDeps;
  const runners = new SessionRunners(deps);
  const attached = runners.attach(session as never);
  connected();
  return attached;
}

describe('SessionRunners features', () => {
  it('keeps what a runner says it can do', async () => {
    expect((await attachWith({ features: ['title', 'other'] }))?.features).toEqual(['title', 'other']);
  });

  it.each([
    ['absent', {}],
    ['not a list', { features: 'title' }],
    ['a list with something else in it', { features: ['title', 1] }],
    ['null', { features: null }],
  ])('treats features %s as none', async (_name, welcome) => {
    expect((await attachWith(welcome))?.features).toEqual([]);
  });
});

describe('SessionRunners work', () => {
  it('takes a runner from before schedules to have none', async () => {
    const work = { selfTurn: null, background: [] };
    expect((await attachWith({ work }))?.work).toEqual({ ...work, schedules: [], schedulesUnknown: false });
  });
});
