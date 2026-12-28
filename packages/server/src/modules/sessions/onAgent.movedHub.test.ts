// The data folder copied to another machine gets an ID of its own, so it does not speak to the runners the old one left on the
// agent: while their claude lives it starts no second one, and once it has ended the conversation is resumed.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixture, destroyFixture, fakeLog, isAlive, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

describe('a hub whose data moved to another machine', () => {
  it('refuses while the earlier runner lives, then resumes', async () => {
    fixture = createFixture();
    const timing = { hublessMs: 25_000 };
    hub = await startHarness(fixture, { timing });
    const session = await newConversation(hub.sessions, fixture);
    const send = (text: string) => hub.sessions.service.send(session, { id: randomUUID(), text, kind: 'typed' });
    const lastState = () => hub.sessions.service.detail(session).turns.at(-1)!.state;
    await send('one');
    await until(() => lastState() === 'completed', 'the first turn');
    const { pid, claudePid } = runnerRecord(fixture, session);
    hub.close();

    const file = path.join(fixture.dataDir, 'hub-id');
    const before = JSON.parse(fs.readFileSync(file, 'utf8')) as { id: string; machine: string };
    fs.writeFileSync(file, JSON.stringify({ ...before, machine: 'another-machine' }));
    hub = await startHarness(fixture, { timing });
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as { id: string }).id).not.toBe(before.id);
    expect(isAlive(claudePid)).toBe(true);
    await expect(send('too early')).rejects.toMatchObject({ code: 'runner_unreachable' });
    expect(fakeLog(fixture).filter((entry) => entry.start)).toHaveLength(1);

    await until(() => !isAlive(pid) && !isAlive(claudePid), 'the earlier runner to end by itself', 60_000);
    await send('two');
    await until(() => lastState() === 'completed', 'the turn on the new machine');
    const starts = fakeLog(fixture).filter((entry) => entry.start).map((entry) => entry.start as string[]);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toContain('--resume');
  });
});
