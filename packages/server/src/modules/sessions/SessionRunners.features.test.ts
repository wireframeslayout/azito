import { describe, expect, it, vi } from 'vitest';
import { SessionRunners, type SessionRunnersDeps } from './SessionRunners';

async function attachWith(welcome: Record<string, unknown>, schedulesUnknown = false) {
  let connected!: () => void;
  const link = { close: vi.fn(), ack: vi.fn(), respond: vi.fn() };
  const session = { id: 1, harness: 'claude', generation: 1, runnerInstance: 1, updatedAt: '2026-01-01 00:00:00', problem: null, serverName: 'local', schedulesUnknown };
  const marked = vi.fn();
  const noticed = vi.fn();
  const deps = {
    maxChatsOf: () => 1,
    host: {
      connect: () => new Promise((resolve) => {
        connected = () => resolve({ link, welcome: { work: {}, launchSignature: '', openRequests: [], ...welcome } });
      }),
    },
    sessions: { find: () => session, setSchedulesUnknown: marked },
    turns: { cursor: () => 0, unfinished: () => [], latest: () => ({ id: 9, notices: [] }), addNotice: noticed },
    requests: { unsent: () => [] },
    tools: { runnerAlive: vi.fn() },
    machineOf: () => 'box',
    blocked: () => null,
    warn: () => {},
  } as unknown as SessionRunnersDeps;
  const runners = new SessionRunners(deps);
  const attached = runners.attach(session as never);
  connected();
  return Object.assign((await attached)!, { runners, marked, noticed });
}

describe('SessionRunners features', () => {
  it('keeps what a runner says it can do', async () => {
    expect((await attachWith({ features: ['title', 'other'] })).features).toEqual(['title', 'other']);
  });

  it.each([
    ['absent', {}],
    ['not a list', { features: 'title' }],
    ['a list with something else in it', { features: ['title', 1] }],
    ['null', { features: null }],
  ])('treats features %s as none', async (_name, welcome) => {
    expect((await attachWith(welcome)).features).toEqual([]);
  });
});

describe('SessionRunners work', () => {
  it('does not take a runner from before schedules to have none', async () => {
    const work = { selfTurn: null, background: [] };
    expect((await attachWith({ work })).work).toEqual({ ...work, schedules: [], schedulesUnknown: true });
  });

  it('keeps what a runner from before `schedules_unknown` lists, and says there may be more', async () => {
    const schedules = [{ id: 's1' }];
    const work = { selfTurn: null, background: [], schedules, schedulesUnknown: false };
    expect((await attachWith({ features: ['title'], work })).work).toMatchObject({ schedules, schedulesUnknown: true });
  });

  it('takes a runner that knows of the doubt at its word', async () => {
    const work = { selfTurn: null, background: [], schedules: [], schedulesUnknown: false };
    expect((await attachWith({ features: ['schedules_unknown'], work })).work).toEqual(work);
  });
});

describe('the doubt about the schedules of a conversation', () => {
  it('is the runner\'s once one that was told of it is there, whatever it says of them by then', async () => {
    const { marked, noticed } = await attachWith({ features: ['schedules_unknown'], work: { schedules: [], schedulesUnknown: false } }, true);
    expect(marked).toHaveBeenCalledWith(1, false);
    expect(noticed).not.toHaveBeenCalled();
  });

  it('stays with the hub with a runner from before it, and what that means is said', async () => {
    const { marked, noticed } = await attachWith({ features: ['title'] }, true);
    expect(marked).not.toHaveBeenCalled();
    expect(noticed).toHaveBeenCalledWith(9, { kind: 'schedules_uncounted' });
  });
});

describe('a permission mode', () => {
  const session = { id: 1, harness: 'claude', permissionMode: 'default' } as never;

  it('is sent again, also when it equals what runs, while a change has no answer', async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const attached = attachWith({ features: ['permission_mode'], launchSignature: JSON.stringify([null, null, 'bypassPermissions', '/w', null]), work: { selfTurn: null, background: [] } });
      const runner = await attached;
      Object.assign(runner.link, { setPermissionMode: (_id: string, mode: string) => { sent.push(mode); return new Promise(() => {}); } });
      for (const mode of ['default', 'bypassPermissions']) {
        const synced = runner.runners.syncPermissionMode({ id: 1, harness: 'claude', permissionMode: mode } as never);
        await vi.advanceTimersByTimeAsync(10_000);
        await synced;
      }
      expect(sent).toEqual(['default', 'bypassPermissions']);
    } finally {
      vi.useRealTimers();
    }
  });
  const running = async (features: string[]) => {
    const welcome = { features, launchSignature: JSON.stringify([null, null, 'bypassPermissions', '/w', null]), work: { selfTurn: null, background: [] } };
    return attachWith(welcome);
  };

  it('is not asked of a runner from before it, and stays pending', async () => {
    // The mock link has no `setPermissionMode`: asking would throw.
    const { runners } = await running([]);
    await runners.syncPermissionMode(session);
    expect(runners.isPermissionPending(session)).toBe(true);
  });
});
