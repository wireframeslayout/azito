// A row a later version wrote for a harness this one does not have: it is shown, and nothing is started as another.
import { randomUUID } from 'crypto';
import { contract } from '@azito/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../shared/keyedMutex';
import { ConversationGate } from './ConversationGate';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { createFixture, destroyFixture, fakeLog, newConversation, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

// Each test starts real processes; on a busy machine that takes well over the default timeout.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const UNSUPPORTED = { status: 409, code: 'harness_unsupported' };
const message = () => ({ id: randomUUID(), text: 'hello', kind: 'typed' as const });
const starts = () => fakeLog(fixture).filter((entry) => entry.start);
const rename = (id: number): void => {
  hub.db.prepare("UPDATE sessions SET harness = 'other' WHERE id = ?").run(id);
};

async function otherConversation(): Promise<number> {
  const id = await newConversation(hub.sessions, fixture);
  rename(id);
  return id;
}

describe('a conversation of an unknown harness', () => {
  it('is listed and opened, as the API describes it', async () => {
    const id = await otherConversation();
    const list = contract['GET /api/sessions'].response.parse(service().list({ archived: false }));
    expect(list).toMatchObject([{ id, harness: 'other', applied: null }]);
    expect(contract['GET /api/sessions/:id'].response.parse(service().detail(id)).session.harness).toBe('other');
  });

  it('takes no message, is not forked, read or opened in a CLI, and starts nothing', async () => {
    const id = await otherConversation();
    await expect(service().send(id, message())).rejects.toMatchObject(UNSUPPORTED);
    await expect(hub.sessions.forks.create(id, { requestId: randomUUID(), entryUuid: 'e', title: null, cwd: null })).rejects.toMatchObject(UNSUPPORTED);
    await expect(hub.sessions.handoff.toTerminal(id, false)).rejects.toMatchObject(UNSUPPORTED);
    await expect(hub.sessions.transcript.read(id, {})).rejects.toMatchObject(UNSUPPORTED);
    expect(service().detail(id).turns).toEqual([]);
    expect(starts()).toEqual([]);
  });

  it('is not gone on with after a cut-off message', async () => {
    const id = await newConversation(hub.sessions, fixture);
    await service().send(id, message());
    await until(() => service().detail(id).turns.at(-1)!.state === 'completed', 'the turn');
    hub.db.prepare("UPDATE session_turns SET state = 'broken' WHERE session_id = ?").run(id);
    hub.db.prepare("UPDATE session_commands SET body = 'hello' WHERE session_id = ?").run(id);
    rename(id);
    // A row never changes its harness under a hub that is running: the next one reads it so.
    hub.close();
    hub = await startHarness(fixture);
    const turnId = service().detail(id).turns[0].id;
    await expect(service().resolve(id, turnId, { action: 'continue', id: randomUUID() })).rejects.toMatchObject(UNSUPPORTED);
    expect(starts()).toHaveLength(1);
  });

  it('leaves the runner another version started alone', async () => {
    const id = await newConversation(hub.sessions, fixture);
    await service().send(id, message());
    await until(() => service().detail(id).turns.at(-1)!.state === 'completed', 'the turn');
    rename(id);
    hub.close();
    hub = await startHarness(fixture);
    expect(service().summary(id).applied).toBeNull();
    await expect(service().send(id, message())).rejects.toMatchObject(UNSUPPORTED);
    expect(starts()).toHaveLength(1);
  });

  it('is not launched again in the window a CLI has it in', async () => {
    const id = await otherConversation();
    const sessions = new SqliteSessionRepository(hub.db);
    sessions.setOwner(id, 'cli', 'chat-window');
    // No window row is needed for what is asked here.
    hub.db.pragma('foreign_keys = OFF');
    sessions.setWindow(id, 5);
    const windowRemade = vi.fn();
    const run = vi.fn(async () => undefined);
    const gate = new ConversationGate({ sessions, mutex: new KeyedMutex(), windowRemade } as never);
    await expect(gate.launching({ ids: [sessions.find(id)!.harnessSessionId], windowId: 5 }, run)).rejects.toMatchObject(UNSUPPORTED);
    expect(run).not.toHaveBeenCalled();
    expect(windowRemade).not.toHaveBeenCalled();
  });
});
