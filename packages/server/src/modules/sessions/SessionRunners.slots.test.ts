// What `idleCandidates` counts has to be what `endIdle` could end right now: a conversation another operation holds is not
// available, and counting it lets a start end others before it is refused.
import { describe, expect, it, vi } from 'vitest';
import { SessionRunners, type RunnerEvents, type SessionRunnersDeps } from './SessionRunners';

function setup(max: number | null = 1) {
  const sessions = new Map<number, { id: number; generation: number; runnerInstance: number; updatedAt: string; problem: null; serverName: string }>();
  const running = new Set<number>();
  const closers = new Map<number, () => void>();
  const deps = {
    maxChatsOf: () => max,
    host: {
      connect: (ref: { sessionId: number }, _instance: number, _afterSeq: number, handlers: { onClose(): void }) => {
        closers.set(ref.sessionId, handlers.onClose);
        const link = {
          close: vi.fn(), ack: vi.fn(), respond: vi.fn(),
          shutdown: vi.fn(() => { running.delete(ref.sessionId); closers.get(ref.sessionId)?.(); }),
        };
        return Promise.resolve({ link, welcome: { work: { selfTurn: null, background: [] }, launchSignature: '', openRequests: [] } });
      },
      isRunning: async (id: number) => running.has(id),
    },
    sessions: { find: (id: number) => sessions.get(id) ?? null },
    turns: { cursor: () => 0, unfinished: () => [], undelivered: () => [] },
    requests: { hasWaiting: () => false, unsent: () => [] },
    tools: { runnerAlive: vi.fn() },
    machineOf: () => 'box',
    storedOnMachine: async () => [],
    blocked: () => null,
    warn: () => {},
  } as unknown as SessionRunnersDeps;
  const runners = new SessionRunners(deps);
  const attach = async (id: number): Promise<void> => {
    const session = { id, harness: 'claude', generation: 1, runnerInstance: 1, updatedAt: '2026-01-01 00:00:00', problem: null, serverName: 'box' };
    sessions.set(id, session);
    running.add(id);
    expect(await runners.attach(session as never)).not.toBeNull();
  };
  const listen = (locked: Set<number>, ifFree: RunnerEvents['ifFree']): void => {
    runners.listen({ changed: () => {}, partial: () => {}, lost: () => {}, resume: () => {}, ifFree, isFree: (id) => !locked.has(id) });
  };
  return { runners, attach, listen };
}

describe('SessionRunners idle candidates', () => {
  it('does not count an idle conversation another operation holds, and refuses before ending any', async () => {
    const { runners, attach, listen } = setup(1);
    await attach(1);
    await attach(2);
    const ifFree = vi.fn(async (_id: number, work: () => Promise<boolean>) => work());
    listen(new Set([1]), ifFree);

    await expect(runners.slots.reserve(3)).rejects.toMatchObject({ code: 'too_many_conversations', details: { limit: 1, serverName: 'box' } });
    expect(ifFree).not.toHaveBeenCalled();
  });

  it('ends the free idle conversations when they are enough for the start', async () => {
    const { runners, attach, listen } = setup(1);
    await attach(1);
    await attach(2);
    const ifFree = vi.fn(async (_id: number, work: () => Promise<boolean>) => work());
    listen(new Set(), ifFree);

    await expect(runners.slots.reserve(3)).resolves.toBeUndefined();
    expect(ifFree).toHaveBeenCalledTimes(2);
    expect(runners.get(1)).toBeNull();
    expect(runners.get(2)).toBeNull();
  });
});
