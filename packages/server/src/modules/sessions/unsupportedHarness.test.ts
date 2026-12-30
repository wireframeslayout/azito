// A row a later version wrote for a harness this one does not have: it is shown, and nothing is started as another.
import { randomUUID } from 'crypto';
import { contract } from '@azito/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../shared/keyedMutex';
import { ConversationGate } from './ConversationGate';
import { ForkPoints } from './forkPoint';
import { SessionHandoff } from './SessionHandoff';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { UnseenHandback } from './unseenHandback';
import { createFixture, destroyFixture, fakeLog, isAlive, killRunnerAndClaude, newConversation, openDb, runnerRecord, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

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
/** How far the runner's output was read, asked of the file while no hub has it open. */
const fixtureCursor = (id: number): unknown[] => {
  const db = openDb(fixture);
  try {
    return db.prepare('SELECT * FROM session_cursors WHERE session_id = ?').all(id);
  } finally {
    db.close();
  }
};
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
    await expect(service().answer(id, 1, { behavior: 'allow' } as never, null)).rejects.toMatchObject(UNSUPPORTED);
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

  it('refuses a message for that before anything that passes with time', async () => {
    const id = await otherConversation();
    new SqliteSessionRepository(hub.db).setOwner(id, 'cli', 'chat-window');
    await expect(service().send(id, message())).rejects.toMatchObject(UNSUPPORTED);
  });

  // What the runner left is not read as Claude Code's: a version that has the harness takes it up as it was.
  it.each(['the runner', 'the runner and its program'])('is left as it was when %s ended, until the user stops it', async (ended) => {
    const id = await newConversation(hub.sessions, fixture);
    await service().send(id, { ...message(), text: `hold:${fixture.root}/never` });
    await until(() => service().detail(id).turns[0].state === 'running', 'the turn to start');
    const { pid, claudePid } = runnerRecord(fixture, id);
    rename(id);
    hub.close();
    if (ended === 'the runner') process.kill(pid, 'SIGKILL'); else killRunnerAndClaude({ pid, claudePid });
    await until(() => !isAlive(pid) && (ended === 'the runner' || !isAlive(claudePid)), 'them to be gone');
    const readUpTo = () => hub.db.prepare('SELECT * FROM session_cursors WHERE session_id = ?').all(id);
    const before = fixtureCursor(id);
    hub = await startHarness(fixture);
    expect(readUpTo()).toEqual(before);
    expect(service().detail(id).turns[0].state).toBe('running');

    await expect(service().interrupt(id)).resolves.toEqual({ interrupted: true });
    expect(isAlive(claudePid)).toBe(false);
    expect(readUpTo()).toEqual(before);
    expect(service().detail(id)).toMatchObject({ session: { activity: 'idle' }, turns: [{ state: 'interrupted' }] });
    await service().archive(id, false);
    expect(service().summary(id).archivedAt).not.toBeNull();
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

describe('what would read or touch a conversation of an unknown harness', () => {
  it('does not take it back from the CLI while its window is there: nothing is ended, closed or read', async () => {
    const terminal = { find: vi.fn(), locate: vi.fn(), exists: vi.fn(), close: vi.fn(), end: vi.fn(), mayStillBeOpen: vi.fn(async () => true) };
    const claudeFolder = vi.fn();
    const setOwner = vi.fn();
    const session = { id: 1, owner: 'cli', harness: 'other', serverName: 'local', windowId: 5, cliWindow: null };
    const unseen = new UnseenHandback({ sessions: { setOwner }, runners: {}, terminal, tools: {}, changed: () => {}, warn: () => {} } as never);
    const handoff = new SessionHandoff({
      delivery: { exclusive: (_id: number, work: () => Promise<unknown>) => work() },
      sessions: { find: () => session }, server: () => ({ name: 'local' }), terminal, claudeFolder, unseen,
    } as never);
    await expect(handoff.toChat(1, {} as never)).rejects.toMatchObject({ status: 409, code: 'cli_window_open' });
    const { mayStillBeOpen, ...others } = terminal;
    expect(mayStillBeOpen).toHaveBeenCalledOnce();
    for (const touched of [...Object.values(others), claudeFolder, setOwner]) expect(touched).not.toHaveBeenCalled();
  });

  it.each([['claude', true], ['other', false]])('has a fork of %s due for its check: %s', (harness, due) => {
    const session = { problem: null, archivedAt: null, harness, harnessSessionId: 'new', forkSource: { target: 'new', verified: false } };
    const points = new ForkPoints({ sessions: { find: () => session }, turns: { recent: () => [{ state: 'completed' }] } } as never);
    expect(points.isDue(1)).toBe(due);
  });
});
