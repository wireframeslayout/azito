// Which harness an agent server is asked for, against an agent that knows the names and one from before them. The "other"
// harness is Claude Code's with what tells it apart changed: an agent from before the names must not run it.
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeHarness } from './harness/claudeHarness';
import {
  createFixture, destroyFixture, fakeLog, isAlive, newConversation, runnerRecord, startHarness, testAgentOf, until, type Fixture, type Harness,
} from './testing/sessionHarness';

// Hoisted above the imports: the harness reads it while it is set up.
vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
// Each test starts real processes; on a busy machine that takes well over the default timeout.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
const { everyAgentRunsIt, terminal } = claudeHarness;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
});

afterEach(async () => {
  Object.assign(claudeHarness, { everyAgentRunsIt, terminal });
  hub.close();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const message = () => ({ id: randomUUID(), text: 'hello', kind: 'typed' as const });
const starts = () => fakeLog(fixture).filter((entry) => entry.start);
const completed = (id: number) => until(() => service().detail(id).turns.at(-1)?.state === 'completed', 'the turn');

describe('an agent from before harness names', () => {
  it('runs a Claude Code conversation as before', async () => {
    testAgentOf(fixture).predatesHarnessNames = true;
    const id = await newConversation(hub.sessions, fixture);
    await service().send(id, message());
    await completed(id);
    expect(starts()).toHaveLength(1);
  });

  it('is asked to start nothing of another harness', async () => {
    testAgentOf(fixture).predatesHarnessNames = true;
    const id = await newConversation(hub.sessions, fixture);
    claudeHarness.everyAgentRunsIt = false;
    await expect(service().send(id, message())).rejects.toMatchObject({ status: 409, code: 'agent_outdated' });
    expect(testAgentOf(fixture).launches).toBe(0);
    expect(starts()).toEqual([]);
  });
});

describe('an agent that knows the harness', () => {
  it('starts it, asked first', async () => {
    const id = await newConversation(hub.sessions, fixture);
    claudeHarness.everyAgentRunsIt = false;
    await service().send(id, message());
    await completed(id);
    expect(testAgentOf(fixture).launches).toBe(1);
  });
});

describe('a harness without a CLI', () => {
  it('is not opened in a terminal, and the chat keeps the conversation', async () => {
    const id = await newConversation(hub.sessions, fixture);
    await service().send(id, message());
    await completed(id);
    claudeHarness.terminal = undefined;
    await expect(hub.sessions.handoff.toTerminal(id, false)).rejects.toMatchObject({ status: 409, code: 'terminal_unsupported' });
    expect(service().detail(id).session.owner).toBe('chat');
    expect(hub.db.prepare('SELECT COUNT(*) AS n FROM windows').get()).toEqual({ n: 0 });
  });
});

describe('a conversation of a harness the agent does not have (a hub put back to an earlier version)', () => {
  it('can be archived once its runner has ended', async () => {
    const id = await newConversation(hub.sessions, fixture);
    await service().send(id, message());
    await completed(id);
    const { pid, claudePid } = runnerRecord(fixture, id);
    hub.db.prepare("UPDATE sessions SET harness = 'other' WHERE id = ?").run(id);
    hub.close();
    // Both are this test's own.
    for (const target of [pid, claudePid]) process.kill(target, 'SIGKILL');
    await until(() => !isAlive(pid) && !isAlive(claudePid), 'them to be gone');
    hub = await startHarness(fixture);
    await service().archive(id, false);
    expect(service().summary(id).archivedAt).not.toBeNull();
  });
});
