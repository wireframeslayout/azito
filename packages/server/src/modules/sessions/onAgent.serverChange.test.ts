// A server that is removed, closed off or pointed elsewhere while its conversations are in use.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../shared/keyedMutex';
import { readHubId } from './host/hubId';
import { agentRecords } from './agentRecords';
import { agentHostOf } from './runnersEverywhere';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { createFixture, deliveries, destroyFixture, fakeLog, isAlive, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let session: number;
let lock: KeyedMutex;
let held: (() => void) | null = null;

afterEach(async () => {
  held?.();
  hub.close();
  await destroyFixture(fixture);
});

async function begin(timing: { idleMs?: number } = {}): Promise<void> {
  fixture = createFixture();
  lock = new KeyedMutex();
  hub = await startHarness(fixture, { serverLock: lock, timing });
  session = await newConversation(hub.sessions, fixture);
}

const send = (text: string, id = randomUUID()) => hub.sessions.service.send(session, { id, text, kind: 'typed' });
const server = () => hub.serverRepo.findByName('local')!;
const turns = () => hub.sessions.service.detail(session).turns;
const detail = () => hub.sessions.service.detail(session).session;
const starts = () => fakeLog(fixture).filter((entry) => entry.start);
const release = (name: string) => path.join(fixture.root, name);
const folder = () => path.join(fixture.dataDir, 'sessions', `g2-${session}`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Holds the server's lock as a removal does, until `letGo`. `asked`: something else has come to wait for it. */
async function takeServer(): Promise<{ letGo: () => void; asked: () => boolean }> {
  await new Promise<void>((taken) => {
    void lock.withLock('local', () => new Promise<void>((resolve) => {
      held = resolve;
      taken();
    }));
  });
  const waiting = vi.spyOn(lock, 'withLock');
  return { letGo: held!, asked: () => waiting.mock.calls.some(([key]) => key === 'local') };
}

describe('a start and a removal of its server', () => {
  it('do not overlap: the removal sees the start under way and changes nothing', async () => {
    await begin({ idleMs: 300 });
    await send('one');
    await until(() => turns()[0].state === 'completed', 'the first turn');
    const { pid } = runnerRecord(fixture, session);
    await until(() => !isAlive(pid), 'the idle runner to end');
    // (A loaded machine may have needed a second start for the first message.)
    const before = detail().runnerInstance;
    const started = starts().length;
    const { letGo, asked } = await takeServer();
    const sent = send(`hold:${release('a')}`);
    // Written down, and now starting: the conversation is held and the start waits for the server.
    await until(asked, 'the start to wait for the server');
    // Not even numbered: a start takes its number under the server's lock. (`claude` itself takes longer to show.)
    expect(detail().runnerInstance).toBe(before);
    expect(await hub.sessions.servers.release(server())).toEqual([expect.stringContaining(`conversation ${session}`)]);
    letGo();
    await sent;
    await until(() => starts().length === started + 1, 'claude');
  });

  it('starts nothing on a server that was removed while it waited', async () => {
    await begin();
    const { letGo, asked } = await takeServer();
    const sent = send('hi');
    sent.catch(() => undefined);
    await until(asked, 'the start to wait for the server');
    hub.db.prepare("DELETE FROM servers WHERE name = 'local'").run();
    letGo();
    await expect(sent).rejects.toMatchObject({ code: expect.stringMatching(/^server_/) });
    expect(starts()).toHaveLength(0);
  });

  it('keeps the files of a runner that holds its conversation, whoever asks', async () => {
    await begin();
    await send(`hold:${release('b')}`);
    await until(() => turns()[0].state === 'running', 'the work');
    const agents = {
      sessions: new SqliteSessionRepository(hub.db), serverRepo: hub.serverRepo, transportFactory: hub.transportFactory, hubId: readHubId(fixture.dataDir),
      records: agentRecords(fixture.dataDir, readHubId(fixture.dataDir)),
    };
    await expect(agentHostOf(agents, server()).remove(session)).rejects.toMatchObject({ code: 'runner_still_running' });
    expect(fs.existsSync(folder())).toBe(true);
  });
});

describe('a runner whose conversation is gone from the database', () => {
  it('is still counted and keeps the server from being removed while it works', async () => {
    await begin();
    await send(`hold:${release('c')}`);
    await until(() => turns()[0].state === 'running', 'the work');
    const { pid } = runnerRecord(fixture, session);
    const removed = session;
    hub.db.prepare('DELETE FROM sessions WHERE id = ?').run(removed);
    expect(await hub.sessions.servers.running(server())).toBe(1);
    expect(await hub.sessions.servers.release(server())).toEqual([expect.stringContaining(`conversation ${removed}`)]);
    expect(isAlive(pid)).toBe(true);
  });
});

describe('a server that is pointed elsewhere', () => {
  it('stops using the old connections and goes on once the new address is checked', async () => {
    await begin();
    await send(`bg:${release('d')}`);
    await until(() => turns()[0]?.state === 'completed', 'the turn');
    const before = server();
    const port = before.agentPort;
    hub.db.prepare("UPDATE servers SET agent_port = 1 WHERE name = 'local'").run();
    hub.transportFactory.invalidate('local');
    hub.sessions.serverChanged(before);
    expect(detail().background).toEqual([]);
    await until(() => detail().activity === 'unreachable', 'the new address to be tried', 45_000);
    hub.db.prepare("UPDATE servers SET agent_port = ? WHERE name = 'local'").run(port);
    hub.transportFactory.invalidate('local');
    await until(() => detail().background.length === 1, 'the conversation again', 60_000);
  });
});

describe('a hub whose data was moved', () => {
  it('does not send again by itself what had not ended: it is left to the person', async () => {
    await begin();
    const id = randomUUID();
    await send(`hold:${release('e')}`, id);
    await until(() => turns()[0].state === 'running', 'the work');
    hub.close();
    const file = path.join(fixture.dataDir, 'hub-id');
    const before = JSON.parse(fs.readFileSync(file, 'utf8')) as object;
    fs.writeFileSync(file, JSON.stringify({ ...before, machine: 'another-machine' }));
    hub = await startHarness(fixture, { serverLock: lock });
    expect(turns()[0]).toMatchObject({ state: 'broken', reason: 'hub_moved' });
    await pause(1000);
    expect(deliveries(fixture, id)).toBe(1);
  });
});
