// A host that answers late (an agent server over the network): what comes in between its answers must not send a message
// twice or out of order.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunnerDirectory } from './host/RunnerDirectory';
import { createFixture, deliveries, destroyFixture, fakeLog, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

// Each test starts real processes; on a busy machine that takes well over the default timeout.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let session: number;

const late = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10 + Math.random() * 60));

/** Every read of the host takes a while, and its answer is as old as the moment it was asked. */
function slowDownHost(): void {
  for (const name of ['hasStarted', 'readOutput', 'readLedger', 'errorText', 'storedSessionIds', 'isRunning'] as const) {
    const original = RunnerDirectory.prototype[name] as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(RunnerDirectory.prototype, name).mockImplementation(async function (this: RunnerDirectory, ...args: unknown[]) {
      const answer = await original.apply(this, args);
      await late();
      return answer as never;
    });
  }
}

beforeEach(async () => {
  fixture = createFixture();
  slowDownHost();
  hub = await startHarness(fixture);
  session = await newConversation(hub.sessions, fixture);
});

afterEach(async () => {
  hub.close();
  vi.restoreAllMocks();
  await destroyFixture(fixture);
});

const turns = () => hub.sessions.service.detail(session).turns;
const sent = () => fakeLog(fixture).flatMap((entry) => (typeof entry.user === 'string' ? [entry.user] : []));
const send = (id: string, text: string) => hub.sessions.service.send(session, { id, text, kind: 'typed' });
const allEnded = () => turns().every((turn) => !['accepted', 'running'].includes(turn.state));

describe('a host that answers late', () => {
  it('sends each message once, in order, when the runner is gone and several things look at once', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await send(ids[0], 'one');
    await until(allEnded, 'the first turn');
    process.kill(runnerRecord(fixture, session).pid, 'SIGKILL');
    const recovering = hub.sessions.recover();
    // Not awaited one by one: they queue behind whatever is reading the files.
    await Promise.all([recovering, send(ids[1], 'two'), send(ids[2], 'three'), send(ids[1], 'two'), send(ids[3], 'four')]);
    await until(allEnded, 'the turns');
    expect(sent()).toEqual(ids);
    expect(turns().map((turn) => turn.state)).toEqual(['completed', 'completed', 'completed', 'completed']);
  });

  it('takes in what was written while no hub was there once, before what is sent next', async () => {
    const first = randomUUID();
    const next = randomUUID();
    const release = path.join(fixture.root, 'release');
    await send(first, `hold:${release}`);
    hub.close();
    fs.writeFileSync(release, '');
    const output = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1', 'output.jsonl');
    await until(() => fs.existsSync(output) && fs.readFileSync(output, 'utf8').includes('"state":"completed"'), 'the end to be written');
    process.kill(runnerRecord(fixture, session).pid, 'SIGKILL');
    hub = await startHarness(fixture, { recover: false });
    await Promise.all([hub.sessions.recover(), send(next, 'next')]);
    await until(allEnded, 'the turns');
    expect(turns().map((turn) => turn.state)).toEqual(['completed', 'completed']);
    expect(sent()).toEqual([first, next]);
    expect(deliveries(fixture, first)).toBe(1);
  });
});
