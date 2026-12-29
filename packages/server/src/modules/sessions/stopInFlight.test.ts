// A question to the machine that is answered after the hub has stopped (and stopped waiting): nothing is written by what
// comes after it.
import { randomUUID } from 'crypto';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessions } from './createSessions';
import { createFixture, destroyFixture, newConversation, openDb, runnerRecord, sessionsDeps, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

describe('a hub that stops while a machine has not answered', () => {
  it('writes nothing when the answer comes', async () => {
    fixture = createFixture();
    hub = await startHarness(fixture);
    const session = await newConversation(hub.sessions, fixture);
    await hub.sessions.service.send(session, { id: randomUUID(), text: `hold:${path.join(fixture.root, 'never')}`, kind: 'typed' });
    await until(() => hub.sessions.service.detail(session).turns[0].state === 'running', 'the work');
    const { pid, claudePid } = runnerRecord(fixture, session);
    hub.close();
    // Both are gone, so what the next hub finds is a turn to be cut off.
    process.kill(pid, 'SIGKILL');
    process.kill(claudePid, 'SIGKILL');

    const db = openDb(fixture);
    const deps = sessionsDeps(fixture, db);
    let answer!: () => void;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    let asked = false;
    const real = deps.transportFactory.getTransport.bind(deps.transportFactory);
    deps.transportFactory.getTransport = (server) => {
      const transport = real(server);
      return Object.assign(Object.create(transport), {
        listProcesses: async () => {
          asked = true;
          await held;
          return transport.listProcesses();
        },
      });
    };
    const next = createSessions(deps);
    const recovering = next.recover().catch(() => undefined);
    await until(() => asked, 'the question');
    await next.stop();
    const state = () => (db.prepare('SELECT state FROM session_turns WHERE session_id = ?').get(session) as { state: string }).state;
    answer();
    await recovering;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(state()).toBe('running');
    db.close();
  });
});
