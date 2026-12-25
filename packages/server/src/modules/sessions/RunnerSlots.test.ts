import { describe, expect, it, vi } from 'vitest';
import { RunnerSlots, type SlotChecks } from './RunnerSlots';

/** Conversations 1-9 are on one machine, 11-19 on another. */
const machineOf = (id: number): string => (id < 10 ? 'a' : 'b');

function slots(checks: Partial<SlotChecks> = {}) {
  return new RunnerSlots(1, {
    machineOf, isRunning: async () => true, isConnected: () => true, existing: async () => [], endIdle: async () => false, ...checks,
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
    const s = slots({ endIdle, isConnected: (id) => !(ended && id === 11), isRunning: async (id) => !(ended && id === 11) });
    await s.reserve(1);
    await s.reserve(11);
    s.settle(1);
    s.settle(11);
    await s.reserve(12);
    expect(endIdle).toHaveBeenCalledWith(12);
  });

  it('does not wait for another machine to be counted', async () => {
    const s = slots({ existing: (id) => (machineOf(id) === 'b' ? new Promise<number[]>(() => {}) : Promise.resolve([])) });
    void s.reserve(11);
    await s.reserve(1);
  });

  it('counts what was running before by machine', async () => {
    const s = slots({ existing: async (id) => (machineOf(id) === 'a' ? [1] : []) });
    await s.reserve(11);
    await expect(s.reserve(2)).rejects.toMatchObject({ code: 'too_many_conversations' });
  });
});
