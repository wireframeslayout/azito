// A conversation goes between the chat and a terminal, and only one of them writes to it at any time: wherever a step
// fails, one of the two can still open it.
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { FakeTerminal } from './testing/fakeTerminal';
import {
  createFixture, destroyFixture, deliveries, isAlive, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness,
} from './testing/sessionHarness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let terminal: FakeTerminal;
let hub: Harness;
let session: number;

beforeEach(async () => {
  fixture = createFixture();
  terminal = new FakeTerminal(fixture);
  hub = await startHarness(fixture, { terminal: (db) => terminal.build(db) });
  session = await newConversation(hub.sessions, fixture);
});

afterEach(async () => {
  hub.close();
  terminal.destroy();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const handoff = () => hub.sessions.handoff;
const view = () => service().detail(session).session;
const turns = () => service().detail(session).turns;
const send = (text: string, id: string = randomUUID()) => service().send(session, { id, text });
const finished = () => until(() => !['accepted', 'running'].includes(turns().at(-1)!.state), 'the turn');
const run = async (text: string) => {
  await send(text);
  await finished();
};
const windows = () => new SqliteWindowRepository(hub.db);
const toChat = (end = false, conversation: 'terminal' | 'chat' | null = null) => handoff().toChat(session, { end, conversation });

async function open(): Promise<number> {
  const { windowId } = await handoff().toTerminal(session);
  await until(() => terminal.live().length > 0, 'the CLI');
  return windowId;
}

describe('handing a conversation to a terminal', () => {
  it('ends the chat process first, resumes it there with its settings, and takes it back with what the terminal did', async () => {
    await run('one');
    await service().update(session, { model: 'sonnet' });
    const runner = runnerRecord(fixture, session);
    const { harnessSessionId, generation } = view();

    for (let round = 1; round <= 3; round += 1) {
      const windowId = await open();
      expect(isAlive(runner.pid) || isAlive(runner.claudePid)).toBe(false);
      expect(view()).toMatchObject({ owner: 'cli', windowId, generation: generation + 2 * round - 1 });
      expect(terminal.starts().at(-1)!.argv).toEqual(['--resume', harnessSessionId, '--dangerously-skip-permissions', '--model', 'sonnet']);
      expect(terminal.starts().at(-1)!.cwd).toBe(fixture.project);
      await expect(send('not from the chat')).rejects.toMatchObject({ code: 'owned_by_terminal' });
      await expect(service().archive(session)).rejects.toMatchObject({ code: 'owned_by_terminal' });
      // Asked again: the window it has, and no second CLI.
      await expect(handoff().toTerminal(session)).resolves.toEqual({ windowId });
      expect(terminal.live()).toHaveLength(1);

      await expect(toChat()).rejects.toMatchObject({ code: 'terminal_running' });
      expect(view().owner).toBe('cli');
      await toChat(true);
      expect(view()).toMatchObject({ owner: 'chat', windowId: null, generation: generation + 2 * round });
      expect(terminal.live()).toEqual([]);
      expect(windows().findById(windowId)).toBeUndefined();
      const id = randomUUID();
      await send(`round ${round}`, id);
      await finished();
      expect(deliveries(fixture, id)).toBe(1);
    }
    expect(turns().every((turn) => turn.state === 'completed')).toBe(true);
  });

  it('two devices asking at once get one window and one CLI', async () => {
    const [a, b] = await Promise.all([handoff().toTerminal(session), handoff().toTerminal(session)]);
    expect(a).toEqual(b);
    await until(() => terminal.live().length === 1, 'the CLI');
    expect(terminal.starts()).toHaveLength(1);
  });

  it.each([
    ['the agent works', async () => { await send(`hold:${path.join(fixture.root, 'r')}`); }, 'busy'],
    ['background work runs', async () => { await run(`bg:${path.join(fixture.root, 'r')}`); }, 'background_running'],
    ['a question waits', async () => {
      await send('ask');
      await until(() => view().activity === 'waiting', 'the question');
    }, 'waiting_input'],
  ])('is refused while %s, and nothing of it is dropped', async (_name, arrange, code) => {
    await arrange();
    await expect(handoff().toTerminal(session)).rejects.toMatchObject({ code });
    expect(view().owner).toBe('chat');
    expect(terminal.starts()).toEqual([]);
    expect(isAlive(runnerRecord(fixture, session).claudePid)).toBe(true);
  });

  it('stays with the chat when the terminal cannot be opened', async () => {
    await run('one');
    terminal.failTyping = true;
    await expect(handoff().toTerminal(session)).rejects.toMatchObject({ code: 'terminal_failed' });
    expect(view()).toMatchObject({ owner: 'chat', windowId: null });
    expect(windows().findAll()).toEqual([]);
    await run('two');
    expect(turns().at(-1)!.state).toBe('completed');
  });

  it('leaves the terminal to itself when the hub goes back to an earlier version', async () => {
    await run('one');
    await open();
    expect(await hub.sessions.runningWork.find()).toEqual([]);
    await hub.sessions.stopRunners();
    expect(terminal.live()).toHaveLength(1);
  });

  it('can go either way when the hub ended between handing over and the window', async () => {
    new SqliteSessionRepository(hub.db).setOwner(session, 'cli');
    await open();
    await toChat(true);
    new SqliteSessionRepository(hub.db).setOwner(session, 'cli');
    await toChat();
    expect(view().owner).toBe('chat');
    await run('still here');
  });
});

describe('going back to the chat', () => {
  it('needs no `end` when the CLI was left by hand', async () => {
    await open();
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    await toChat();
    expect(view().owner).toBe('chat');
  });

  it('waits for a claude whose window was taken out of the list', async () => {
    const windowId = await open();
    windows().remove(windowId);
    await expect(toChat(true)).rejects.toMatchObject({ code: 'runner_unreachable' });
    expect(view().owner).toBe('cli');
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    await toChat();
    expect(view().owner).toBe('chat');
  });

  it.each(['terminal', 'chat'] as const)('asks which conversation after /clear there, and goes on with the %s one', async (choice) => {
    await run('one');
    const before = view().harnessSessionId;
    const windowId = await open();
    const after = randomUUID();
    // What the hooks record for the window.
    windows().update(windowId, { agentSessionId: after });
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: after } });
    expect(view().owner).toBe('cli');
    expect(terminal.live()).toHaveLength(1);
    await toChat(true, choice);
    expect(view().harnessSessionId).toBe(choice === 'terminal' ? after : before);
    expect(service().detail(session).conversations.map((c) => c.harnessSessionId)).toEqual(choice === 'terminal' ? [before] : []);
  });
});

describe('who may write', () => {
  it('a terminal may resume a conversation only while the chat does not hold it', async () => {
    const repo = new SqliteSessionRepository(hub.db);
    const id = view().harnessSessionId;
    expect(repo.isChatOwned(id)).toBe(true);
    await open();
    expect(repo.isChatOwned(id)).toBe(false);
  });

  it('a claude a user started on it stops the next message while the chat process is idle', async () => {
    await run('one');
    const other = terminal.startElsewhere(['--resume', view().harnessSessionId]);
    await until(() => terminal.live().length === 1, 'the other CLI');
    await expect(send('two')).rejects.toMatchObject({ code: 'open_elsewhere' });
    other.kill('SIGKILL');
    await until(() => terminal.live().length === 0, 'it to end');
    await run('two');
  });
});
