// A step's `claude` that an earlier version started still has the hub's key: it is not left in use.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uiTokenEnv } from '../../shared/auth/uiTokenEnv';
import {
  createFixture, destroyFixture, fakeLog, isAlive, runnerRecord, startHarness, until, type Fixture, type Harness, type HarnessOptions,
} from './testing/sessionHarness';

const TOKEN = 'the-token';
const HASH = createHash('sha256').update(TOKEN).digest('hex');
const options: HarnessOptions = { claudeEnv: () => uiTokenEnv(TOKEN) };

let fixture: Fixture;
let hub: Harness;
let session: number;

// Real runner processes, started twice in a test: over the default 5 s on a loaded machine (3 to 6 s measured).
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture, options);
  await hub.sessions.service.trust(1, 'local', fixture.project);
  session = (await hub.sessions.service.create({
    projectId: 1, serverName: 'local', cwd: null, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions',
  })).id;
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const send = async (text: string) => (await hub.sessions.service.send(session, { id: randomUUID(), text, kind: 'typed' })).turn;
const lastState = () => hub.sessions.service.detail(session).turns.at(-1)!.state;
const ended = () => until(() => !['accepted', 'running'].includes(lastState()), 'the turn');
/** What each `claude` that was started had of the key. */
const keys = () => fakeLog(fixture).filter((entry) => entry.start).map((entry) => entry.uiHash);

/**
 * As an earlier version left it: the conversation is started as a chat's is (with the key, and nothing in its signature
 * about one), and is a step's from here on. The hub then goes away, its runner staying, and comes up again.
 */
async function comeUpAsAStep(): Promise<void> {
  hub.db.prepare('UPDATE sessions SET for_step = 1 WHERE id = ?').run(session);
  await hub.sessions.stop();
  hub.db.close();
  hub = await startHarness(fixture, options);
}

describe('a step\'s runner started with the key', () => {
  it('is ended once it has nothing to do, and the next start has no key', async () => {
    await send('hi');
    await ended();
    const { pid } = runnerRecord(fixture, session);
    await comeUpAsAStep();
    await until(() => !isAlive(pid), 'the old runner to be ended');
    await send('again');
    await ended();
    expect(keys()).toEqual([HASH, '']);
  });

  it('is not cut off in the middle of a turn, and is ended after it', async () => {
    const release = path.join(fixture.root, 'go');
    await send(`hold:${release}`);
    await until(() => lastState() === 'running', 'the turn to run');
    const { pid } = runnerRecord(fixture, session);
    await comeUpAsAStep();
    // Several looks of the hub go by.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(isAlive(pid)).toBe(true);
    expect(lastState()).toBe('running');
    fs.writeFileSync(release, '');
    await ended();
    expect(lastState()).toBe('completed');
    await until(() => !isAlive(pid), 'the old runner to be ended');
    await send('again');
    await ended();
    expect(keys()).toEqual([HASH, '']);
  });

  it('leaves the runner of an ordinary chat as it is', async () => {
    await send('hi');
    await ended();
    const { pid } = runnerRecord(fixture, session);
    await hub.sessions.stop();
    hub.db.close();
    hub = await startHarness(fixture, options);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await send('again');
    await ended();
    expect(isAlive(pid)).toBe(true);
    expect(keys()).toEqual([HASH]);
  });
});
