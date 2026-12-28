// Removing an agent server (or closing it off) while conversations run there, and what is left behind on it.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixture, destroyFixture, isAlive, networkOf, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';
import { SqliteServerRepository } from '../servers/SqliteServerRepository';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let session: number;

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

async function converse(text: string): Promise<void> {
  fixture = createFixture();
  hub = await startHarness(fixture);
  session = await newConversation(hub.sessions, fixture);
  await hub.sessions.service.send(session, { id: randomUUID(), text, kind: 'typed' });
}

const server = () => new SqliteServerRepository(hub.db, null).findByName('local')!;
const state = () => hub.sessions.service.detail(session).turns[0].state;
const folder = () => path.join(fixture.dataDir, 'sessions', `g2-${session}`);

describe('an agent server with conversations', () => {
  it('is not let go while one works', async () => {
    await converse(`hold:${path.join(os.tmpdir(), randomUUID())}`);
    await until(() => state() === 'running', 'the work');
    expect(await hub.sessions.servers.running(server())).toBe(1);
    expect(await hub.sessions.servers.release(server())).toEqual([expect.stringContaining(`conversation ${session}`)]);
    expect(isAlive(runnerRecord(fixture, session).pid)).toBe(true);
    expect(fs.existsSync(folder())).toBe(true);
  });

  it('ends the idle runners and removes their files when it is', async () => {
    await converse('hi');
    await until(() => state() === 'completed', 'the turn');
    const { pid } = runnerRecord(fixture, session);
    // A release waits a few seconds for a runner to end; one that takes longer is named, and the user asks again.
    await vi.waitFor(async () => expect(await hub.sessions.servers.release(server())).toEqual([]), { timeout: 30_000 });
    expect(isAlive(pid)).toBe(false);
    expect(fs.existsSync(folder())).toBe(false);
  });

  it('can be let go while it cannot be reached and nothing is on record', async () => {
    await converse('hi');
    await until(() => state() === 'completed', 'the turn');
    networkOf(fixture).cut();
    expect(await hub.sessions.servers.release(server())).toEqual([]);
    await expect(hub.sessions.servers.running(server())).rejects.toThrow();
  });

  it('is cleared of the files of a conversation the hub no longer has, at the next start', async () => {
    await converse('hi');
    await until(() => state() === 'completed', 'the turn');
    const left = folder();
    const { pid } = runnerRecord(fixture, session);
    hub.db.prepare('DELETE FROM sessions WHERE id = ?').run(session);
    hub.close();
    // A start asks the runner to end and waits a few seconds for it; the files of one that takes longer go at a later start.
    hub = await startHarness(fixture);
    await until(() => !isAlive(pid), 'the runner to end');
    await hub.sessions.recover();
    expect(fs.existsSync(left)).toBe(false);
  });

  it('lets a server that never had a conversation go, also when it cannot be reached or cannot hold one', async () => {
    await converse('hi');
    await until(() => state() === 'completed', 'the turn');
    const add = hub.db.prepare("INSERT INTO servers (name, type, host, agent_port, host_platform, host_arch) VALUES (?, 'agent', '127.0.0.1', 1, ?, 'x64')");
    add.run('never', 'linux');
    add.run('windows', 'win32');
    for (const name of ['never', 'windows']) {
      const other = new SqliteServerRepository(hub.db, null).findByName(name)!;
      expect(await hub.sessions.servers.release(other)).toEqual([]);
      expect(await hub.sessions.servers.running(other)).toBe(0);
    }
  });
});
