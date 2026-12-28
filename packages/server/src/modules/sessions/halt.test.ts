import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFixture, destroyFixture, isAlive, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness,
} from './testing/sessionHarness';

let fixture: Fixture;
let harness: Harness;

beforeEach(async () => {
  fixture = createFixture();
  harness = await startHarness(fixture);
});

afterEach(async () => {
  harness.close();
  await destroyFixture(fixture);
});

const flag = (name: string): string => path.join(fixture.root, name);
const send = (id: number, text: string) => harness.sessions.service.send(id, { id: crypto.randomUUID(), text, kind: 'step' });

describe('halt', { timeout: 60_000 }, () => {
  it('stops a message that is still on its way when it is called', async () => {
    const id = await newConversation(harness.sessions, fixture);
    const sending = send(id, `hold:${flag('never')}`);
    await harness.sessions.service.halt(id, 5000);
    const { turn } = await sending;
    await until(() => harness.sessions.service.detail(id).turns[0].state === 'interrupted', `turn ${turn.id} to be interrupted`);
  });

  it('ends the claude of a runner that was lost in the middle of background work', async () => {
    const id = await newConversation(harness.sessions, fixture);
    const { turn } = await send(id, `bg:${flag('never')}`);
    await until(() => harness.sessions.service.progress(id, turn.commandId).turn?.state === 'completed', 'the turn to end');
    const { pid, claudePid } = runnerRecord(fixture, id);
    process.kill(pid, 'SIGKILL');
    await until(() => !isAlive(pid), 'the runner to be gone');
    expect(isAlive(claudePid)).toBe(true);
    await harness.sessions.service.halt(id, 5000);
    expect(isAlive(claudePid)).toBe(false);
    expect(fs.existsSync(flag('never'))).toBe(false);
  });
});
