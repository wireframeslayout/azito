// A connection that is made after the hub began to stop: it is let go, and nothing is taken in through it.
import { describe, expect, it, vi } from 'vitest';
import { SessionRunners, type SessionRunnersDeps } from './SessionRunners';

describe('SessionRunners.close', () => {
  it('registers nothing that connects afterwards', async () => {
    let connected!: () => void;
    const link = { close: vi.fn() };
    const runnerAlive = vi.fn();
    const deps = {
      maxChatsOf: () => 1,
      host: {
        connect: () => new Promise((resolve) => { connected = () => resolve({ link, welcome: { work: {}, launchSignature: '', openRequests: [] } }); }),
      },
      turns: { cursor: () => 0 },
      tools: { runnerAlive },
      machineOf: () => 'box',
    } as unknown as SessionRunnersDeps;
    const runners = new SessionRunners(deps);
    const attached = runners.attach({ id: 1, harness: 'claude', generation: 1, runnerInstance: 1, updatedAt: '2026-01-01 00:00:00' } as never);
    runners.close();
    connected();
    await expect(attached).resolves.toBeNull();
    expect(link.close).toHaveBeenCalled();
    expect(runnerAlive).not.toHaveBeenCalled();
    expect(runners.get(1)).toBeNull();
  });
});
