// A receipt that did not come back and a ledger that cannot be read: whether claude has the message is not known, so it is not
// decided, however often that happens.
import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../shared/keyedMutex';
import { RunnerUnreachableError } from './host/RunnerLink';
import { SessionDelivery, type SessionDeliveryDeps } from './SessionDelivery';

const session = { id: 1, generation: 1, problem: null } as never;

function delivery(readLedger: () => Promise<Map<string, never>>) {
  const finish = vi.fn();
  const command = { id: 'c1', state: 'sent', body: 'hi' };
  const runner = { claudeExit: 'gone', link: { command: async () => { throw new RunnerUnreachableError('lost'); } } };
  const deps = {
    host: { readLedger },
    runners: { ensure: async () => runner, assertNotBlocked: () => {} },
    turns: { command: () => command, markSent: () => {}, finish, markReceived: () => {} },
    mutex: new KeyedMutex(), changed: () => {}, warn: () => {},
  } as unknown as SessionDeliveryDeps;
  return { delivery: new SessionDelivery(deps), finish };
}

describe('a lost receipt with a ledger that cannot be read', () => {
  it('leaves the message undecided, also after many tries', async () => {
    const t = delivery(async () => { throw new Error('agent unreachable'); });
    for (let i = 0; i < 6; i += 1) await t.delivery.deliver(session, 'c1');
    expect(t.finish).not.toHaveBeenCalled();
  });
});
