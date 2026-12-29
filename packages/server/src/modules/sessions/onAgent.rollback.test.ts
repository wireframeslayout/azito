// What `azito rollback` sees of the conversations on agent servers: it asks each machine, ends the idle runners, and takes a
// machine it cannot reach as "not checked" unless the user named it.
import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findActiveWork } from '../system/generation/activeWork';
import { conversationWork, stopRunners } from './runningConversations';
import { runnersEverywhere } from './runnersEverywhere';
import { readHubId } from './host/hubId';
import { agentRecords } from './agentRecords';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { createFixture, destroyFixture, isAlive, newConversation, openDb, runnerRecord, sessionsDeps, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

afterEach(async () => {
  db?.close();
  hub.close();
  await destroyFixture(fixture);
});

async function withIdleRunner() {
  fixture = createFixture();
  hub = await startHarness(fixture);
  const session = await newConversation(hub.sessions, fixture);
  await hub.sessions.service.send(session, { id: randomUUID(), text: 'hi', kind: 'typed' });
  await until(() => hub.sessions.service.detail(session).turns.at(-1)!.state === 'completed', 'the turn');
  return { session, record: runnerRecord(fixture, session) };
}

/** The database as the command opens it, once the hub is stopped. */
function stoppedHubDb() {
  hub.close();
  db = openDb(fixture);
}
let db: ReturnType<typeof openDb>;

function everywhere(accepted: string[] = []) {
  const deps = sessionsDeps(fixture, db);
  return runnersEverywhere({
    local: { storedSessionIds: async () => [], whatRuns: async () => null, isRunning: async () => false, probe: async () => null, stop: async () => undefined },
    accepted: new Set(accepted),
    sessions: new SqliteSessionRepository(deps.db),
    serverRepo: deps.serverRepo,
    transportFactory: deps.transportFactory,
    hubId: readHubId(fixture.dataDir),
    records: agentRecords(fixture.dataDir, readHubId(fixture.dataDir)),
    log: () => undefined,
  });
}

describe('a rollback with conversations on an agent server', () => {
  it('does not count an idle runner as work, and ends it', async () => {
    const { record } = await withIdleRunner();
    stoppedHubDb();
    const runners = everywhere();
    expect(await findActiveWork([conversationWork(db, runners)])).toEqual([]);
    await stopRunners(db, runners, () => {});
    await until(() => !isAlive(record.pid) && !isAlive(record.claudePid), 'the runner to end');
  });

  it('refuses while an agent cannot be reached, unless the user accepts that', async () => {
    await withIdleRunner();
    stoppedHubDb();
    db.prepare("UPDATE servers SET agent_port = 1 WHERE name = 'local'").run();
    const lines = await findActiveWork([conversationWork(db, everywhere())]);
    expect(lines).toEqual([expect.stringContaining('could not be checked')]);
    expect(await findActiveWork([conversationWork(db, everywhere(['local']))])).toEqual([]);
  });

  it('does not ask for a machine that cannot hold a conversation, or that never had one', async () => {
    await withIdleRunner();
    stoppedHubDb();
    const add = db.prepare("INSERT INTO servers (name, type, host, agent_port, host_platform, host_arch) VALUES (?, 'agent', '127.0.0.1', 1, ?, 'x64')");
    add.run('never', 'linux');
    add.run('windows', 'win32');
    expect(await findActiveWork([conversationWork(db, everywhere())])).toEqual([]);
    await stopRunners(db, everywhere(), () => {});
  });

  it('still refuses for a machine whose conversations are gone from the database, while it cannot be reached', async () => {
    const { session } = await withIdleRunner();
    stoppedHubDb();
    db.prepare('DELETE FROM sessions WHERE id = ?').run(session);
    db.prepare("UPDATE servers SET agent_port = 1 WHERE name = 'local'").run();
    expect(await findActiveWork([conversationWork(db, everywhere())])).toEqual([expect.stringContaining('could not be checked')]);
  });
});
