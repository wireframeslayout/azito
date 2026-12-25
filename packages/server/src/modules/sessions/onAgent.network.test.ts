// The link to an agent is lost while its runners work: they carry on, the hub picks each of them up again by itself once the
// agent can be reached, and no message is given to claude twice.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixture, deliveries, destroyFixture, networkOf, newConversation, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let session: number;

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

async function begin(): Promise<void> {
  fixture = createFixture();
  hub = await startHarness(fixture);
  await hub.sessions.recover();
  session = await newConversation(hub.sessions, fixture);
}

const send = async (text: string) => (await hub.sessions.service.send(session, { id: randomUUID(), text })).turn;
const turns = () => hub.sessions.service.detail(session).turns;
const detail = () => hub.sessions.service.detail(session).session;
const release = (name: string) => path.join(fixture.root, name);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.each([
  ['closed', () => networkOf(fixture).cut()],
  ['half-open', () => networkOf(fixture).freeze()],
])('a link to the agent that is %s', (_name, lose) => {
  it('is made again for a conversation with only background work left, and its end is taken in', async () => {
    await begin();
    await send(`bg:${release('done')}`);
    await until(() => turns()[0].state === 'completed', 'the turn');
    lose();
    // Longer than the hub needs to notice, also where nothing says the link is gone.
    await until(() => detail().activity !== 'running' || detail().background.length === 0, 'the hub to let the link go', 45_000);
    fs.writeFileSync(release('done'), '');
    await pause(1000);
    networkOf(fixture).restore();
    // No one asks for anything: the hub comes back by itself and sees the turn claude began about the ended task.
    await until(() => detail().activity === 'running', `the turn of its own (${detail().activity})`, 45_000);
    fs.writeFileSync(release('done.done'), '');
    await until(() => detail().activity === 'idle', 'idle');
  });

  it('gives a message sent just before to claude once', async () => {
    await begin();
    await send(`bg:${release('never')}`);
    await until(() => turns()[0].state === 'completed', 'the first turn');
    lose();
    const id = randomUUID();
    await hub.sessions.service.send(session, { id, text: 'while away' }).catch(() => undefined);
    await pause(1000);
    networkOf(fixture).restore();
    await until(() => turns().length === 2 && turns()[1].state === 'completed', 'the message', 45_000);
    expect(deliveries(fixture, id)).toBe(1);
  });
});
