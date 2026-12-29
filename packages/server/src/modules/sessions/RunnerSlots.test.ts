import { describe, expect, it, vi } from 'vitest';
import { RunnerSlots, type SlotChecks } from './RunnerSlots';

/** Conversations 1-9 are on one machine, 11-19 on another. */
const machineOf = (id: number): string => (id < 10 ? 'a' : 'b');

function slots(max: number | null = 1, checks: Partial<SlotChecks> = {}) {
  return new RunnerSlots(() => max, {
    machineOf, isRunning: async () => true, isConnected: () => true, existing: async () => [], endIdle: async () => false, scheduled: () => [], idleCandidates: () => 0, ...checks,
  });
}

describe('RunnerSlots', () => {
  it('counts the places of each machine apart', async () => {
    const s = slots();
    await s.reserve(1);
    await s.reserve(11);
    await expect(s.reserve(2)).rejects.toMatchObject({ code: 'too_many_conversations' });
    await expect(s.reserve(12)).rejects.toMatchObject({ code: 'too_many_conversations' });
  });

  it('asks for room only on the machine that is full', async () => {
    let ended = false;
    const endIdle = vi.fn(async () => { ended = true; return true; });
    const s = slots(1, { endIdle, scheduled: () => [], idleCandidates: (id) => (machineOf(id) === 'b' && !ended ? 1 : 0), isConnected: (id) => !(ended && id === 11), isRunning: async (id) => !(ended && id === 11) });
    await s.reserve(1);
    await s.reserve(11);
    s.settle(1);
    s.settle(11);
    await s.reserve(12);
    expect(endIdle).toHaveBeenCalledWith(12);
  });

  it('does not wait for another machine to be counted', async () => {
    const s = slots(1, { existing: (id) => (machineOf(id) === 'b' ? new Promise<number[]>(() => {}) : Promise.resolve([])) });
    void s.reserve(11);
    await s.reserve(1);
  });

  it('counts what was running before by machine', async () => {
    const s = slots(1, { existing: async (id) => (machineOf(id) === 'a' ? [1] : []) });
    await s.reserve(11);
    await expect(s.reserve(2)).rejects.toMatchObject({ code: 'too_many_conversations' });
  });

  it('gives the server and the current limit with the refusal', async () => {
    const s = slots(1, { existing: async () => [1] });
    await expect(s.reserve(2)).rejects.toMatchObject({
      code: 'too_many_conversations',
      details: { limit: 1, serverName: 'a' },
      message: expect.stringContaining("server's overview"),
    });
  });

  it('reads the limit on every check: a change applies at once', async () => {
    let max: number | null = 1;
    const maxOf = (): number | null => max;
    const s = new RunnerSlots(() => maxOf(), { machineOf, isRunning: async () => true, isConnected: () => true, existing: async () => [], endIdle: async () => false, scheduled: () => [], idleCandidates: () => 0 });
    await s.reserve(1);
    await s.reserve(11);
    s.settle(1);
    s.settle(11);
    await expect(s.reserve(2)).rejects.toMatchObject({ code: 'too_many_conversations' });
    max = 2;
    await expect(s.reserve(2)).resolves.toBeUndefined();
  });

  it('keeps running conversations when the limit is lowered, and ends only as many idle ones as the start needs', async () => {
    let max: number | null = 3;
    const gone = new Set<number>();
    const endIdle = vi.fn(async (wanted: number) => {
      for (const id of [1, 2, 3]) {
        if (id !== wanted && !gone.has(id)) { gone.add(id); return true; }
      }
      return false;
    });
    const s = new RunnerSlots(() => max, {
      machineOf, existing: async () => [], endIdle, scheduled: () => [],
      idleCandidates: (wanted) => [1, 2, 3].filter((id) => id !== wanted && !gone.has(id)).length,
      isConnected: (id) => !gone.has(id), isRunning: async (id) => !gone.has(id),
    });
    for (const id of [1, 2, 3]) await s.reserve(id);
    for (const id of [1, 2, 3]) s.settle(id);

    max = 2;
    await s.reserve(4);

    // Running 3 > limit 2: two have to be ended so that the new one fits (3 - 2 + 1).
    expect(endIdle).toHaveBeenCalledTimes(2);
    expect(gone.size).toBe(2);
  });

  it('refuses when fewer idle conversations can be ended than the start needs, without ending any', async () => {
    let max: number | null = 4;
    const endIdle = vi.fn(async () => true);
    const s = new RunnerSlots(() => max, {
      machineOf, existing: async () => [], endIdle, scheduled: () => [], idleCandidates: () => 1,
      isConnected: () => true, isRunning: async () => true,
    });
    for (const id of [1, 2, 3]) await s.reserve(id);
    for (const id of [1, 2, 3]) s.settle(id);

    max = 1;
    await expect(s.reserve(4)).rejects.toMatchObject({ code: 'too_many_conversations', details: { limit: 1, serverName: 'a' } });
    expect(endIdle).not.toHaveBeenCalled();
  });

  it('never refuses nor ends a conversation when the limit is unlimited', async () => {
    const endIdle = vi.fn(async () => true);
    const s = slots(null, { endIdle, scheduled: () => [], idleCandidates: () => 10 });
    for (let id = 1; id <= 5; id++) await s.reserve(id);
    expect(endIdle).not.toHaveBeenCalled();
  });

  it('uses a different limit for each machine', async () => {
    const s = new RunnerSlots((machine) => (machine === 'a' ? 1 : null), {
      machineOf, isRunning: async () => true, isConnected: () => true, existing: async () => [], endIdle: async () => false, scheduled: () => [], idleCandidates: () => 0,
    });
    await s.reserve(1);
    await s.reserve(11);
    await s.reserve(12);
    await s.reserve(13);
    await expect(s.reserve(2)).rejects.toMatchObject({ code: 'too_many_conversations', details: { limit: 1, serverName: 'a' } });
  });

  it('refuses an ended conversation resumed after the limit was lowered to what the others now fill', async () => {
    let max: number | null = 3;
    const running = new Set([1, 2, 3]);
    const s = new RunnerSlots(() => max, {
      machineOf, existing: async () => [], endIdle: async () => false, scheduled: () => [], idleCandidates: () => 0,
      isConnected: (id) => running.has(id), isRunning: async (id) => running.has(id),
    });
    for (const id of [1, 2, 3]) await s.reserve(id);
    for (const id of [1, 2, 3]) s.settle(id);
    // Conversation 1 ended by itself; 2 and 3 still run.
    running.delete(1);
    max = 2;
    await expect(s.reserve(1)).rejects.toMatchObject({ code: 'too_many_conversations', details: { limit: 2, serverName: 'a' } });
  });

  it('counts places again when the limit goes from unlimited back to a number', async () => {
    let max: number | null = null;
    const running = new Set<number>();
    const s = new RunnerSlots(() => max, {
      machineOf, existing: async () => [], endIdle: async () => false, scheduled: () => [], idleCandidates: () => 0,
      isConnected: (id) => running.has(id), isRunning: async (id) => running.has(id),
    });
    for (const id of [1, 2, 3]) await s.reserve(id);
    for (const id of [1, 2, 3]) s.settle(id);
    // 1 ended; 2 and 3 still run.
    running.add(2);
    running.add(3);
    max = 2;
    await expect(s.reserve(1)).rejects.toMatchObject({ code: 'too_many_conversations', details: { limit: 2, serverName: 'a' } });
    max = 3;
    await expect(s.reserve(1)).resolves.toBeUndefined();
  });

  it('keeps the place of a conversation whose process cannot be checked', async () => {
    const s = new RunnerSlots(() => 1, {
      machineOf, existing: async () => [], endIdle: async () => false, scheduled: () => [], idleCandidates: () => 0,
      isConnected: () => false, isRunning: async (id) => { if (id === 1) throw new Error('process list failed'); return false; },
    });
    await s.reserve(1);
    s.settle(1);
    // Resuming 1 keeps its place (it may still run) and does not take a second one.
    await expect(s.reserve(1)).resolves.toBeUndefined();
    s.settle(1);
    await expect(s.reserve(2)).rejects.toMatchObject({ code: 'too_many_conversations', details: { limit: 1, serverName: 'a' } });
  });
});
