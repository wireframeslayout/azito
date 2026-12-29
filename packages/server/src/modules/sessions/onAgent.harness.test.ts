// Which harness an agent server is asked for, against an agent that knows the names and one from before them. The "other"
// harness is Claude Code's with what tells it apart changed: an agent from before the names must not run it.
import { randomUUID } from 'crypto';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeHarness } from './harness/claudeHarness';
import {
  createFixture, deliveries, destroyFixture, fakeLog, isAlive, killRunnerAndClaude, newConversation, runnerRecord, startHarness, testAgentOf, until,
  type Fixture, type Harness,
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
    killRunnerAndClaude({ pid, claudePid });
    await until(() => !isAlive(pid) && !isAlive(claudePid), 'them to be gone');
    hub = await startHarness(fixture);
    await service().archive(id, false);
    expect(service().summary(id).archivedAt).not.toBeNull();
  });
});

/** Has the agent's next runners be other than what the hub asks for (`runner/testing/foreignRunner.ts`). */
const foreignRunners = (mode: 'nameless' | 'renamed' | 'stubborn'): void => {
  testAgentOf(fixture).runnerCommand = [
    process.execPath, '--import', pathToFileURL(require.resolve('tsx')).href,
    path.resolve(__dirname, '../../runner/testing/foreignRunner.ts'), mode,
  ];
};
const turn = (id: number) => service().detail(id).turns.at(-1)!;
/** Several looks of the hub go by. */
const looks = () => new Promise((resolve) => setTimeout(resolve, 1500));

describe('a runner that is not of the harness asked for', () => {
  it.each([['nameless', 'agent_outdated'], ['renamed', 'harness_unsupported']] as const)(
    'is given nothing and ended (%s)', async (mode, code) => {
      const id = await newConversation(hub.sessions, fixture);
      claudeHarness.everyAgentRunsIt = false;
      foreignRunners(mode);
      const sent = message();
      await expect(service().send(id, sent)).rejects.toMatchObject({ status: 409, code });
      expect(deliveries(fixture, sent.id)).toBe(0);
      expect(isAlive(runnerRecord(fixture, id).pid)).toBe(false);
      await looks();
      expect(testAgentOf(fixture).launches).toBe(1);
    });

  it('has the key of its tools taken back, also while it stays', async () => {
    const runnerEnded = vi.fn();
    hub.close();
    hub = await startHarness(fixture, {
      tools: () => ({
        grant: () => ({ mcpConfig: '{"mcpServers":{}}', env: {}, allowedTools: [], directHost: '127.0.0.1' }),
        cliGrant: () => ({ mcpConfig: '{"mcpServers":{}}', allowedTools: [], directHost: '127.0.0.1' }),
        runnerEnded, archived: () => {}, runnerAlive: () => {}, cliAlive: () => {}, handedBack: () => {},
      }),
    });
    const id = await newConversation(hub.sessions, fixture);
    claudeHarness.everyAgentRunsIt = false;
    foreignRunners('stubborn');
    await expect(service().send(id, message())).rejects.toMatchObject({ code: 'harness_processes_left' });
    expect(isAlive(runnerRecord(fixture, id).pid)).toBe(true);
    expect(runnerEnded).toHaveBeenCalledWith(id, 1);
  });

  it('is given nothing when the answer of its start was lost and the agent was put back meanwhile', async () => {
    const id = await newConversation(hub.sessions, fixture);
    claudeHarness.everyAgentRunsIt = false;
    foreignRunners('nameless');
    testAgentOf(fixture).losesLaunchReply = true;
    const sent = message();
    await service().send(id, sent);
    testAgentOf(fixture).predatesHarnessNames = true;
    await until(() => turn(id).state === 'failed', 'the message to be given up');
    expect(deliveries(fixture, sent.id)).toBe(0);
    expect(isAlive(runnerRecord(fixture, id).pid)).toBe(false);
    expect(testAgentOf(fixture).launches).toBe(1);
  });

  it('that cannot be ended is not connected to later either, and its processes are named', async () => {
    const id = await newConversation(hub.sessions, fixture);
    claudeHarness.everyAgentRunsIt = false;
    foreignRunners('stubborn');
    const sent = message();
    const left = await service().send(id, sent).then(() => null, (err: Error & { code: string }) => err);
    const { pid, claudePid } = runnerRecord(fixture, id);
    expect(left).toMatchObject({ code: 'harness_processes_left' });
    expect(left!.message).toContain(String(pid));
    expect(left!.message).toContain(String(claudePid));
    await expect(service().send(id, message())).rejects.toMatchObject({ code: 'harness_processes_left' });
    expect(deliveries(fixture, sent.id)).toBe(0);
    expect(testAgentOf(fixture).launches).toBe(1);
  });

  it('of a step\'s conversation is not started over and over', async () => {
    const id = await newConversation(hub.sessions, fixture);
    hub.db.prepare('UPDATE sessions SET for_step = 1 WHERE id = ?').run(id);
    claudeHarness.everyAgentRunsIt = false;
    foreignRunners('nameless');
    await expect(service().send(id, message())).rejects.toMatchObject({ code: 'agent_outdated' });
    await looks();
    expect(testAgentOf(fixture).launches).toBe(1);
  });

  it('that replaces a step\'s runner is refused once, not replaced over and over', async () => {
    const id = await newConversation(hub.sessions, fixture);
    claudeHarness.everyAgentRunsIt = false;
    await service().send(id, message());
    await completed(id);
    const { pid } = runnerRecord(fixture, id);
    // The runner of an ordinary chat still has the hub's key: the next hub does not leave a step with it.
    hub.db.prepare('UPDATE sessions SET for_step = 1 WHERE id = ?').run(id);
    hub.close();
    hub = await startHarness(fixture);
    // After the hub is up: its start puts the agent's runner command back.
    foreignRunners('nameless');
    await until(() => !isAlive(pid), 'the old runner to be ended');
    const sent = message();
    await expect(service().send(id, sent)).rejects.toMatchObject({ code: 'agent_outdated' });
    await looks();
    expect(deliveries(fixture, sent.id)).toBe(0);
    expect(testAgentOf(fixture).launches).toBe(2);
  });

  it('is used as before for Claude Code, which every agent runs', async () => {
    const id = await newConversation(hub.sessions, fixture);
    foreignRunners('nameless');
    await service().send(id, message());
    await completed(id);
  });
});

describe('processes an agent put back to an earlier version will not end', () => {
  it('are named, and once ended by hand the conversation can be archived', async () => {
    const id = await newConversation(hub.sessions, fixture);
    await service().send(id, { ...message(), text: `hold:${fixture.root}/never` });
    await until(() => turn(id).state === 'running', 'the turn to start');
    const { pid, claudePid } = runnerRecord(fixture, id);
    testAgentOf(fixture).refusesEndOrphans = true;
    process.kill(pid, 'SIGKILL');
    await until(() => !isAlive(pid), 'the runner to be gone');
    const refused = await service().interrupt(id).then(() => null, (err: Error & { details: { reason: string } }) => err);
    expect(refused).toMatchObject({ status: 409, code: 'harness_processes_left' });
    expect(refused!.details.reason).toContain(String(claudePid));
    expect(isAlive(claudePid)).toBe(true);

    process.kill(claudePid, 'SIGKILL');
    await until(() => !isAlive(claudePid), 'the program to be gone');
    await service().archive(id, false);
    expect(service().summary(id).archivedAt).not.toBeNull();
  });
});
