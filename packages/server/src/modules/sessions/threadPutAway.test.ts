// Archiving a thread stops and archives its conversations: with real runners, a fake `claude` and stand-in CLI windows.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { KeyedMutex } from '../../shared/keyedMutex';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { ThreadArchiveService, type ThreadRunCloser } from '../threads/ThreadArchiveService';
import { ThreadGate } from '../threads/ThreadGate';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { LocalRunnerHost } from './host/LocalRunnerHost';
import type { ConversationTools } from './ConversationTools';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';
import { FakeTerminal } from './testing/fakeTerminal';
import {
  createFixture, destroyFixture, deliveries, isAlive, killRunnerAndClaude, liveClaudes, runnerRecord, startHarness, until, type Fixture, type Harness,
} from './testing/sessionHarness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const NO_RUNS: ThreadRunCloser = { holdsBatch: () => false, assertCloseable: () => {}, stopSteps: async () => [], close: async () => {}, reopen: () => {} };

let fixture: Fixture;
let terminal: FakeTerminal;
let hub: Harness;
let threads: SqliteThreadRepository;
let archiving: ThreadArchiveService;
let revoked: number[];
let thread: number;

const tools = (): ConversationTools => ({
  grant: () => ({ mcpConfig: '{"mcpServers":{}}', env: {}, allowedTools: [], directHost: '127.0.0.1' }),
  runnerEnded: () => {},
  archived: (id) => revoked.push(id),
  runnerAlive: () => {},
  cliGrant: () => ({ mcpConfig: '{"mcpServers":{}}', allowedTools: [], directHost: '127.0.0.1' }),
  cliAlive: () => {},
  handedBack: () => {},
});

beforeEach(async () => {
  fixture = createFixture();
  terminal = new FakeTerminal(fixture);
  revoked = [];
  hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate), tools });
  threads = new SqliteThreadRepository(hub.db);
  archiving = new ThreadArchiveService(threads, NO_RUNS, hub.sessions.putAway, new ThreadGate(threads, new KeyedMutex()));
  await hub.sessions.service.trust(1, 'local', fixture.project);
  thread = threads.create({ title: 'work', projectId: 1 }).id;
});

afterEach(async () => {
  vi.restoreAllMocks();
  hub.close();
  terminal.destroy();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const repo = () => new SqliteSessionRepository(hub.db);
const turnsOf = (id: number) => service().detail(id).turns;
const file = (name: string) => path.join(fixture.root, name);
const archive = (endConversations = false, id = thread) => archiving.archive(id, OPERATOR_PRINCIPAL, { endConversations });
const isArchived = (id: number) => repo().find(id)!.archivedAt !== null;
const threadArchived = (id = thread) => threads.find(id)!.archivedAt !== null;

async function add(taskId = thread, step?: { title: string; writes: boolean }): Promise<number> {
  const session = await service().create({ projectId: 1, serverName: 'local', cwd: null, taskId, model: null, effort: null, permissionMode: 'bypassPermissions', step });
  return session.id;
}

async function send(id: number, text: string): Promise<string> {
  const commandId = randomUUID();
  await service().send(id, { id: commandId, text, kind: 'typed' });
  return commandId;
}

const finished = (id: number) => until(() => !['accepted', 'running'].includes(turnsOf(id).at(-1)!.state), `the turn of ${id}`);

/** A conversation whose runner is up and doing nothing. */
async function talked(taskId = thread): Promise<number> {
  const id = await add(taskId);
  await send(id, 'hello');
  await finished(id);
  return id;
}

describe('archiving a thread', () => {
  it('stops and archives every conversation, a step\'s and a subthread\'s too, and leaves no process and no key', async () => {
    const child = threads.create({ title: 'sub', projectId: 1, parentId: thread }).id;
    const ids = [await talked(), await add(thread, { title: 'step', writes: true }), await talked(child)];

    await archive();

    expect(ids.map(isArchived)).toEqual([true, true, true]);
    expect(threadArchived()).toBe(true);
    expect(threadArchived(child)).toBe(true);
    expect(liveClaudes(fixture)).toEqual([]);
    expect(revoked.sort()).toEqual(ids.sort());
    await expect(send(ids[0], 'more')).rejects.toMatchObject({ code: 'archived' });
    await expect(add()).rejects.toMatchObject({ code: 'thread_archived' });
  });

  it('refuses while conversations work and names them, and stops them when told to', async () => {
    const working = await add();
    await send(working, `hold:${file('never')}`);
    const background = await add();
    await send(background, `bg:${file('never')}`);
    await finished(background);
    const scheduled = await add();
    await send(scheduled, 'cron:600000');
    await finished(scheduled);

    const numbers = [working, background, scheduled].map((id) => repo().find(id)!.number);
    await expect(archive()).rejects.toMatchObject({
      status: 409,
      code: 'conversations_active',
      details: { conversations: [
        expect.objectContaining({ number: numbers[0], running: ['responding'] }),
        expect.objectContaining({ number: numbers[1], running: ['background'] }),
        expect.objectContaining({ number: numbers[2], running: ['scheduled'] }),
      ] },
    });
    expect(threadArchived()).toBe(false);
    expect([working, background, scheduled].map(isArchived)).toEqual([false, false, false]);

    await archive(true);

    expect([working, background, scheduled].map(isArchived)).toEqual([true, true, true]);
    expect(liveClaudes(fixture)).toEqual([]);
  });

  it('expires a question that waits for the user', async () => {
    const id = await add();
    await send(id, 'ask');
    await until(() => service().detail(id).requests.some((request) => request.state === 'open'), 'the question');

    await archive(true);

    expect(service().detail(id).requests.map((request) => request.state)).toEqual(['expired']);
  });

  it('does not send what had not been delivered: the turn is broken, for the user to decide after a restore', async () => {
    const id = await talked();
    const commandId = randomUUID();
    const session = repo().find(id)!;
    new SqliteTurnRepository(hub.db).record({ id: commandId, sessionId: id, generation: session.generation, kind: 'user', body: 'later', turnKind: 'typed' });

    await archive(true);

    expect(turnsOf(id).at(-1)).toMatchObject({ state: 'broken', reason: 'archived' });
    expect(deliveries(fixture, commandId)).toBe(0);
    await archiving.unarchive(thread);
    await expect(send(id, 'more')).rejects.toMatchObject({ code: 'needs_resolution' });
  });

  it('does not take a sent message without a receipt for one that never arrived', async () => {
    const id = await talked();
    const commandId = randomUUID();
    const turnsRepo = new SqliteTurnRepository(hub.db);
    turnsRepo.record({ id: commandId, sessionId: id, generation: repo().find(id)!.generation, kind: 'user', body: 'later', turnKind: 'typed' });
    turnsRepo.markSent(commandId);

    await archive(true);

    expect(turnsOf(id).at(-1)).toMatchObject({ state: 'broken', reason: 'delivery_unknown' });
    expect(deliveries(fixture, commandId)).toBe(0);
  });

  // The runner takes the message, writes that down and ends between the hub's two looks, whichever comes first.
  it('does not take for undelivered a message that arrived while it was being looked at', async () => {
    const id = await talked();
    const commandId = randomUUID();
    const turnsRepo = new SqliteTurnRepository(hub.db);
    const { generation } = repo().find(id)!;
    turnsRepo.record({ id: commandId, sessionId: id, generation, kind: 'user', body: 'later', turnKind: 'typed' });
    turnsRepo.markSent(commandId);
    let arrived = false;
    const arrive = async (): Promise<void> => {
      if (arrived) return;
      arrived = true;
      fs.appendFileSync(path.join(fixture.dataDir, 'sessions', `g2-${id}`, String(generation), 'commands.log'), `\n${JSON.stringify({ id: commandId, phase: 'delivered' })}\n`);
      const { pid, claudePid } = runnerRecord(fixture, id);
      killRunnerAndClaude({ pid, claudePid });
      await until(() => !isAlive(pid) && !isAlive(claudePid), 'the runner to end');
    };
    const { readLedger, isRunning } = LocalRunnerHost.prototype;
    vi.spyOn(LocalRunnerHost.prototype, 'readLedger').mockImplementation(async function (this: LocalRunnerHost, ref) {
      const read = await readLedger.call(this, ref);
      await arrive();
      return read;
    });
    vi.spyOn(LocalRunnerHost.prototype, 'isRunning').mockImplementation(async function (this: LocalRunnerHost, sessionId) {
      const running = await isRunning.call(this, sessionId);
      await arrive();
      return running;
    });

    await archive(true);

    expect(arrived).toBe(true);
    expect(turnsOf(id).at(-1)!.reason).not.toBe('archived');
  });

  it('stops as delivered a message the runner\'s ledger has, although no receipt came back', async () => {
    const id = await add();
    const commandId = await send(id, `hold:${file('never')}`);
    await until(() => turnsOf(id)[0].state === 'running', 'the work');
    hub.db.prepare("UPDATE session_commands SET state = 'sent' WHERE id = ?").run(commandId);

    await archive(true);

    expect(turnsOf(id)[0].state).not.toBe('broken');
    expect(deliveries(fixture, commandId)).toBe(1);
  });

  it('keeps what was stopped when one cannot be, goes on from there the next time, and restores what it took', async () => {
    const first = await talked();
    const second = await talked();
    const stuck = await talked();
    const remove = LocalRunnerHost.prototype.remove;
    const failing = vi.spyOn(LocalRunnerHost.prototype, 'remove').mockImplementation(async function (this: LocalRunnerHost, id: number) {
      if (id === stuck) throw new AgentUnreachableError('far', 'unreachable');
      return remove.call(this, id);
    });

    await expect(archive()).rejects.toBeInstanceOf(AgentUnreachableError);
    expect([first, second, stuck].map(isArchived)).toEqual([true, true, false]);
    expect(threadArchived()).toBe(false);

    failing.mockRestore();
    // Its runner was ended before the failure: the hub has seen to that in a moment.
    await until(() => !service().progress(stuck, 'none').working, 'the ended runner to be settled');
    await archive();
    expect(isArchived(stuck)).toBe(true);
    expect(threadArchived()).toBe(true);

    await archiving.unarchive(thread);
    expect([first, second, stuck].map(isArchived)).toEqual([false, false, false]);
  });

  it('restores with "restore" what a half-done archive took', async () => {
    const taken = await talked();
    const stuck = await talked();
    const remove = LocalRunnerHost.prototype.remove;
    vi.spyOn(LocalRunnerHost.prototype, 'remove').mockImplementation(async function (this: LocalRunnerHost, id: number) {
      if (id === stuck) throw new AgentUnreachableError('far', 'unreachable');
      return remove.call(this, id);
    });
    await expect(archive()).rejects.toBeInstanceOf(AgentUnreachableError);

    await archiving.unarchive(thread);

    expect(isArchived(taken)).toBe(false);
  });

  it('stops a conversation that was added while the others were being stopped', async () => {
    const first = await talked();
    const remove = LocalRunnerHost.prototype.remove;
    let late: number | null = null;
    vi.spyOn(LocalRunnerHost.prototype, 'remove').mockImplementation(async function (this: LocalRunnerHost, id: number) {
      if (late === null) late = await add();
      return remove.call(this, id);
    });

    await archive();

    expect(late).not.toBeNull();
    expect([first, late!].map(isArchived)).toEqual([true, true]);
  });

  it('has nothing left to do the second time it is asked at once', async () => {
    const id = await talked();
    await Promise.all([archive(), archive()]);
    expect(isArchived(id)).toBe(true);
    expect(revoked).toEqual([id]);
  });

  it('only archives the row of a conversation whose server is not registered any more', async () => {
    const id = await talked();
    hub.db.prepare("UPDATE sessions SET server_name = 'gone' WHERE id = ?").run(id);

    await archive(true);

    expect(isArchived(id)).toBe(true);
    expect(revoked).toEqual([id]);
  });
});

describe('a restored thread', () => {
  it('brings back what was archived with it, not what was archived before, and goes on only when spoken to', async () => {
    const before = await talked();
    const id = await talked();
    await service().archive(before, false);
    await archive();

    await archiving.unarchive(thread);

    expect(isArchived(before)).toBe(true);
    expect(isArchived(id)).toBe(false);
    expect(liveClaudes(fixture)).toEqual([]);
    await send(id, 'and on');
    await finished(id);
    expect(turnsOf(id).at(-1)!.state).toBe('completed');
  });

  it('does not take a restored conversation that does nothing to be responding', async () => {
    const id = await talked();
    const before = service().summary(id);
    await archive();
    await archiving.unarchive(thread);

    expect(service().summary(id)).toMatchObject({ activity: 'idle', lastTurn: before.lastTurn });
    await archive();

    expect(isArchived(id)).toBe(true);
  });

  it('brings back its subthreads\' conversations', async () => {
    const child = threads.create({ title: 'sub', projectId: 1, parentId: thread }).id;
    const id = await talked(child);
    await archive();

    await archiving.unarchive(thread);

    expect(isArchived(id)).toBe(false);
  });

  it('brings them back however the mark comes off', async () => {
    const id = await talked();
    await archive();

    hub.db.prepare('UPDATE tasks SET archived_at = NULL WHERE id = ?').run(thread);

    expect(isArchived(id)).toBe(false);
  });

  it('has the next runner stay for what was scheduled', async () => {
    const id = await add();
    await send(id, 'cron:600000');
    await finished(id);
    await archive(true);
    await archiving.unarchive(thread);
    expect(service().summary(id).schedulesUnknown).toBe(true);

    await send(id, 'cron-list');
    await finished(id);

    await until(() => service().summary(id).schedules.length === 1 && !service().summary(id).schedulesUnknown, 'the list');
  });
});

describe('a conversation in a CLI window', () => {
  /** Opened in a window, with the hooks having said which conversation the CLI is in. */
  async function inCli(): Promise<number> {
    const id = await talked();
    const { windowId } = await hub.sessions.handoff.toTerminal(id, false);
    await until(() => terminal.live().length > 0, 'the CLI');
    const windows = new SqliteWindowRepository(hub.db);
    windows.updateClaudeSessionByPane('local', windows.findById(windowId)!.tmuxTarget, null, repo().find(id)!.harnessSessionId, path.join(fixture.root, '.claude'), false);
    return id;
  }

  async function replaceCli(line: string): Promise<string> {
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    const [name] = terminal.windowNames();
    terminal.type(name, line);
    return name;
  }

  it('is taken back: the CLI ends and its window is closed', async () => {
    const id = await inCli();

    await archive(true);

    expect(isArchived(id)).toBe(true);
    expect(repo().find(id)!.owner).toBe('chat');
    expect(terminal.live()).toEqual([]);
    expect(terminal.windowNames()).toEqual([]);
  });

  it('goes on with the conversation the CLI moved to', async () => {
    const id = await inCli();
    const windows = new SqliteWindowRepository(hub.db);
    const moved = randomUUID();
    windows.updateClaudeSessionByPane('local', windows.findById(repo().find(id)!.windowId!)!.tmuxTarget, null, moved, path.join(fixture.root, '.claude'), false);

    await archive(true);

    expect(isArchived(id)).toBe(true);
    expect(repo().find(id)!.harnessSessionId).toBe(moved);
  });

  it('is archived with the chat\'s own conversation when the CLI did not say which it is in', async () => {
    const id = await talked();
    const own = repo().find(id)!.harnessSessionId;
    await hub.sessions.handoff.toTerminal(id, false);
    await until(() => terminal.live().length > 0, 'the CLI');

    await archive(true);

    expect(isArchived(id)).toBe(true);
    expect(repo().find(id)!.harnessSessionId).toBe(own);
    expect(terminal.live()).toEqual([]);
  });

  it('leaves what else runs in the window, and the window', async () => {
    const id = await inCli();
    const mark = file('still');
    const name = await replaceCli(`sh -c 'sleep 3; touch ${mark}'`);
    await new Promise((resolve) => setTimeout(resolve, 300));

    await archive(true);

    expect(isArchived(id)).toBe(true);
    expect(terminal.windowNames()).toEqual([name]);
    await until(() => fs.existsSync(mark), 'the other work to finish');
  });

  it('is left, with the thread, when another claude runs in the window', async () => {
    const id = await inCli();
    await replaceCli(terminal.command(''));
    await until(() => terminal.live().length === 1, 'the other claude');

    await expect(archive(true)).rejects.toMatchObject({ code: 'terminal_occupied' });

    expect(isArchived(id)).toBe(false);
    expect(threadArchived()).toBe(false);
    expect(terminal.live().every(isAlive)).toBe(true);
    expect(terminal.live()).toHaveLength(1);
  });

  it('is archived as it is when its window is gone', async () => {
    const id = await inCli();
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    terminal.hidden = true;
    await hub.sessions.handoff.recover(id);
    expect(repo().find(id)!.windowState).toBe('cli_window_gone');

    await archive();

    expect(isArchived(id)).toBe(true);
  });

  it('is not ended without the person\'s agreement: the refusal names it', async () => {
    const id = await inCli();
    const listed = { code: 'conversations_active', details: { conversations: [{ number: repo().find(id)!.number, title: repo().find(id)!.title, running: ['in_terminal'] }] } };

    await expect(archive()).rejects.toMatchObject(listed);

    expect(terminal.live()).toHaveLength(1);
    expect(repo().find(id)!.owner).toBe('cli');
    expect(threadArchived()).toBe(false);
  });

  it('is not ended either when its window had been taken to be gone', async () => {
    const id = await inCli();
    repo().setWindowState(id, 'cli_window_gone');

    await expect(archive()).rejects.toMatchObject({ code: 'conversations_active' });

    expect(terminal.live()).toHaveLength(1);
    expect(isArchived(id)).toBe(false);
  });

  it('goes on with its own conversation when the CLI moved to another chat\'s', async () => {
    const other = await talked(threads.create({ title: 'other', projectId: 1 }).id);
    const id = await inCli();
    const own = repo().find(id)!.harnessSessionId;
    const windows = new SqliteWindowRepository(hub.db);
    windows.updateClaudeSessionByPane('local', windows.findById(repo().find(id)!.windowId!)!.tmuxTarget, null, repo().find(other)!.harnessSessionId, path.join(fixture.root, '.claude'), false);

    await archive(true);

    expect(isArchived(id)).toBe(true);
    expect(repo().find(id)!.harnessSessionId).toBe(own);
    expect(isArchived(other)).toBe(false);
  });
});

describe('the user archiving a chat', () => {
  const chat = async (): Promise<{ id: number; thread: number }> => {
    const session = await service().create({ projectId: 1, serverName: 'local', cwd: null, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions' });
    return { id: session.id, thread: session.taskId! };
  };

  it('archives a chat\'s thread with its last conversation, and both come back together', async () => {
    const made = await chat();

    await service().archive(made.id, false);
    expect(threadArchived(made.thread)).toBe(true);

    await archiving.unarchive(made.thread);
    expect(isArchived(made.id)).toBe(false);
  });
});
