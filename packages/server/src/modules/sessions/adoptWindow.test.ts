// The conversation a terminal window has is taken into a chat: refused before anything is touched, or ended and written
// down so that only one of the two writes to it.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationHeldError } from '../agents/ConversationGate';
import { LocalTransport } from '../servers/transport/LocalTransport';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import type { MoveRequest } from './AdoptWindow';
import { ConversationGate } from './ConversationGate';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { FakeTerminal, IDLE_SCREEN } from './testing/fakeTerminal';
import type { SessionError } from './Session';
import { createFixture, destroyFixture, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let terminal: FakeTerminal;
let hub: Harness;
let conversation: string;

beforeEach(async () => {
  fixture = createFixture();
  terminal = new FakeTerminal(fixture);
  hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate) });
  await hub.sessions.service.trust(1, 'local', fixture.project);
  conversation = randomUUID();
  writeRecord(conversation, []);
});

afterEach(async () => {
  hub.close();
  terminal.destroy();
  await destroyFixture(fixture);
});

const windows = () => new SqliteWindowRepository(hub.db);
const rows = () => new SqliteSessionRepository(hub.db).list({ archived: false });
const adoption = () => hub.sessions.adoption;
const claudeDir = () => path.join(fixture.root, '.claude');

function writeRecord(id: string, extra: object[]): void {
  const at = new Date().toISOString();
  const lines = [
    { type: 'user', uuid: randomUUID(), cwd: fixture.project, sessionId: id, timestamp: at, message: { role: 'user', content: 'hello' } },
    { type: 'assistant', uuid: randomUUID(), cwd: fixture.project, sessionId: id, timestamp: at, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] } },
    ...extra,
  ];
  fs.writeFileSync(path.join(fixture.fakeStore, `${id}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
}

/** A window the user made, with `claude` typed into its shell; `args` null: nothing was started in it. */
async function userWindow(args: string | null, { report = true, before = '' } = {}): Promise<number> {
  const name = `user-${randomUUID().slice(0, 8)}`;
  await terminal.openUserWindow(name);
  const windowId = windows().add({
    ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: `work:${name}`,
    muxRef: { kind: 'tmux', workspace: 'work', window: name }, label: 'mine', isPrimary: false, windowType: 'agent', workerType: 'claude',
    workerModel: null, agentSessionId: conversation, launchCommand: null, workingDirectory: fixture.project, paneLayout: null, sleeping: false,
  });
  windows().update(windowId, { labelSource: 'user' });
  if (report) windows().recordClaudeReport(windowId, { pane: name, sessionId: conversation, configDir: claudeDir(), atMs: Date.now() });
  if (before) terminal.type(name, before);
  if (args !== null) {
    const started = terminal.starts().length;
    terminal.type(name, terminal.command(args));
    await until(() => terminal.starts().length > started, 'the CLI');
  }
  return windowId;
}

const threadRows = () => hub.db.prepare('SELECT id, project_id, title, thread_origin, main_session_id, archived_at FROM tasks').all();
const request: MoveRequest = { projectId: 1, permissionMode: 'bypassPermissions', end: false, endSeen: null, conversation: null, seen: null, draft: null };
const move = (windowId: number, over: Partial<MoveRequest> = {}) => adoption().move(windowId, { ...request, ...over });
/** As the screen does it: ends what the refusal listed. */
async function moveAgreeing(windowId: number): Promise<number> {
  const refusal = await move(windowId).then(() => { throw new Error('it was moved without asking'); }, (err: SessionError) => err);
  expect(refusal.code).toBe('terminal_running');
  expect(rows()).toEqual([]);
  return move(windowId, { end: true, endSeen: refusal.details.running as string });
}

describe('moving a terminal window\'s conversation into a chat', () => {
  it('ends its claude, closes the window and goes on in the chat', async () => {
    const windowId = await userWindow(`--resume ${conversation}`);
    expect(await adoption().preview(windowId, 1)).toMatchObject({ refusal: null, draft: null });
    expect(rows()).toEqual([]);

    const id = await moveAgreeing(windowId);

    expect(hub.sessions.service.detail(id).session).toMatchObject({ owner: 'chat', harnessSessionId: conversation, cwd: fixture.project, title: 'mine' });
    expect(terminal.live()).toEqual([]);
    expect(windows().findById(windowId)).toBeUndefined();
  });

  it('puts the chat into a thread of its own at once, titled as the chat is', async () => {
    const id = await move(await userWindow(null));

    const { task_id: threadId } = hub.db.prepare('SELECT task_id FROM sessions WHERE id = ?').get(id) as { task_id: number };
    expect(threadRows()).toEqual([{ id: threadId, project_id: 1, title: 'mine', thread_origin: 'chat', main_session_id: id, archived_at: null }]);
  });

  it('keeps a window where something else runs, and ends only claude', async () => {
    const windowId = await userWindow(`--resume ${conversation}`, { before: 'sleep 60 &' });

    await moveAgreeing(windowId);

    expect(terminal.live()).toEqual([]);
    expect(windows().findById(windowId)).toBeDefined();
    // Making that window again does not start a second claude of the conversation.
    const gate = new ConversationGate({ sessions: new SqliteSessionRepository(hub.db) } as unknown as ConstructorParameters<typeof ConversationGate>[0]);
    expect(() => gate.assert({ ids: [conversation], windowId })).toThrow(ConversationHeldError);
  });

  it('moves a conversation whose claude was ended in the terminal', async () => {
    const windowId = await userWindow(null);

    const id = await move(windowId);

    expect(hub.sessions.service.detail(id).session.owner).toBe('chat');
  });

  it('notes a schedule the terminal made, for the chat\'s next start', async () => {
    writeRecord(conversation, [{ type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'assistant', stop_reason: 'end_turn', content: [
      { type: 'tool_use', id: 't1', name: 'CronCreate', input: { cron: '* * * * *', prompt: 'look' } }, { type: 'text', text: 'scheduled' },
    ] } }]);

    const id = await move(await userWindow(null));

    expect(hub.sessions.service.detail(id).session).toMatchObject({ schedulesUnknown: true });
  });

  it('notes none where the record made none', async () => {
    await move(await userWindow(null));

    expect(rows()[0].schedulesUnknown).toBe(false);
  });

  it('tells what is typed and not sent, and loses only what was shown', async () => {
    const windowId = await userWindow(`--resume ${conversation}`);
    terminal.screen = IDLE_SCREEN.replace('> ', '> half a sentence');

    const seen = await adoption().preview(windowId, 1);

    expect(seen).toMatchObject({ draft: { text: 'half a sentence' }, conversation: { title: 'mine', lastMessage: 'hello' } });
    await expect(move(windowId)).rejects.toMatchObject({ code: 'draft_changed' });
    await expect(move(windowId, { draft: seen.draft!.fingerprint })).rejects.toMatchObject({ code: 'terminal_running' });
    expect(rows()).toEqual([]);
  });

  it('uses up no number when it asks for the agreement to end claude', async () => {
    const windowId = await userWindow(`--resume ${conversation}`);
    const lastNumber = () => (hub.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'windows'").get() as { seq: number }).seq;
    const before = lastNumber();

    await expect(move(windowId)).rejects.toMatchObject({ code: 'terminal_running' });

    expect(lastNumber()).toBe(before);
  });

  it('asks which conversation to go on with before a number is used up', async () => {
    const windowId = await userWindow(`--resume ${conversation}`);
    // Begun in the same folder after this one was last written: the CLI may have moved on to it unreported.
    await new Promise((resolve) => setTimeout(resolve, 50));
    writeRecord(randomUUID(), []);
    const lastNumber = () => (hub.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'windows'").get() as { seq: number }).seq;
    const before = lastNumber();

    const asked = await move(windowId).catch((err: SessionError) => err) as SessionError;

    expect(asked.code).toBe('conversation_unknown');
    expect(lastNumber()).toBe(before);
    const answered = { conversation: 'chat' as const, seen: asked.details.seen as string };
    const refusal = await move(windowId, answered).catch((err: SessionError) => err) as SessionError;
    await move(windowId, { ...answered, end: true, endSeen: refusal.details.running as string });
    expect(rows()).toMatchObject([{ owner: 'chat', harnessSessionId: conversation }]);
  });

  it('is refused while another window that names the conversation runs a claude', async () => {
    const other = await userWindow(`--resume ${conversation}`);
    const windowId = await userWindow(null);

    await expect(move(windowId)).rejects.toMatchObject({ code: 'open_in_another_window', details: { window: expect.stringContaining('mine') } });
    expect(windows().findById(other)).toBeDefined();
    expect(rows()).toEqual([]);
  });

  it('answers one of two requests at once', async () => {
    const windowId = await userWindow(null);

    const outcomes = await Promise.allSettled([move(windowId), move(windowId)]);

    expect(outcomes.filter((each) => each.status === 'fulfilled')).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  it('names the chat that has the conversation already', async () => {
    const id = await move(await userWindow(null));

    await expect(move(await userWindow(null))).rejects.toMatchObject({ code: 'conversation_taken', details: { sessionId: id } });
    expect(threadRows()).toHaveLength(1);
  });

  it('keeps the conversation as the CLI\'s when it is refused after claude was ended', async () => {
    const windowId = await userWindow(`--resume ${conversation}`);
    const running = await move(windowId).catch((err: SessionError) => err.details.running as string) as string;
    terminal.failClosing = true;

    const refused = await move(windowId, { end: true, endSeen: running }).catch((err: SessionError) => err) as SessionError;

    const [row] = rows();
    expect(refused.details.sessionId).toBe(row.id);
    expect(row).toMatchObject({ owner: 'cli', windowId });
    terminal.failClosing = false;
    await hub.sessions.handoff.toChat(row.id, { end: false, endSeen: null, conversation: null, seen: null });
    expect(rows()[0].owner).toBe('chat');
  });

  const refusals: [string, string, () => Promise<number>][] = [
    ['claude was typed without an ID', 'conversation_unidentified', () => userWindow('', { report: false })],
    ['claude does not name the conversation it moved on to', 'terminal_occupied', () => userWindow(`--resume ${randomUUID()}`)],
    ['no hook said where the conversation is kept', 'config_dir_unknown', () => userWindow(`--resume ${conversation}`, { report: false })],
    ['two claudes run in the window', 'multiple_claude', async () => {
      const windowId = await userWindow(`--resume ${conversation}`, { before: `${terminal.command('')} &` });
      await until(() => terminal.live().length === 2, 'both CLIs');
      return windowId;
    }],
    ['claude is working', 'busy', async () => {
      const windowId = await userWindow(`--resume ${conversation}`);
      terminal.screen = `✻ Working… (esc to interrupt)\n${IDLE_SCREEN}`;
      return windowId;
    }],
    ['a background task has not said it ended', 'background_running', async () => {
      const windowId = await userWindow(`--resume ${conversation}`);
      writeRecord(conversation, [{ type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'assistant', stop_reason: 'end_turn', content: [
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', run_in_background: true } }, { type: 'text', text: 'started' },
      ] } }, {
        type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), toolUseResult: { backgroundTaskId: 'b1' },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: b1.' }] },
      }, { type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } }]);
      return windowId;
    }],
    ['the record is not there', 'conversation_missing', async () => {
      const windowId = await userWindow(null);
      fs.rmSync(path.join(fixture.fakeStore, `${conversation}.jsonl`));
      return windowId;
    }],
    ['the window is not Claude Code\'s', 'unsupported_window', async () => {
      const windowId = await userWindow(null);
      windows().update(windowId, { workerType: 'codex' });
      return windowId;
    }],
  ];
  it.each(refusals)('ends and writes nothing when %s', async (_name, code, make) => {
    const windowId = await make();
    const running = terminal.live();

    await expect(move(windowId, { end: true })).rejects.toMatchObject({ code });

    expect(rows()).toEqual([]);
    expect(terminal.live()).toEqual(running);
    expect(windows().findById(windowId)).toBeDefined();
  });

  it('knows no window of another project', async () => {
    const windowId = await userWindow(null);

    await expect(adoption().move(windowId, { ...request, projectId: 2 })).rejects.toMatchObject({ code: 'window_not_found' });
  });

  it('asks for the folder to be trusted first', async () => {
    const windowId = await userWindow(null);
    hub.db.prepare('DELETE FROM project_trust').run();

    await expect(move(windowId)).rejects.toMatchObject({ code: 'trust_required', details: { path: fixture.project } });
    expect(rows()).toEqual([]);
  });

  it('says a Claude Code window can be moved, and no other', async () => {
    const windowId = await userWindow(null);

    expect(adoption().movable(windows().findById(windowId)!)).toBe(true);
    windows().update(windowId, { workerType: 'codex' });
    expect(adoption().movable(windows().findById(windowId)!)).toBe(false);
  });
});

/** As on a host whose elapsed times fall behind its clock: every start reckoned from them comes out later. */
function shiftStarts(ms: number): void {
  const list = LocalTransport.prototype.listProcesses;
  vi.spyOn(LocalTransport.prototype, 'listProcesses').mockImplementation(async function shifted(this: LocalTransport) {
    return (await list.call(this)).map((entry) => ({ ...entry, startMs: entry.startMs === null ? null : entry.startMs + ms }));
  });
}

/** A background agent the record says was launched at `atMs` and has not said ended. */
function backgroundAgent(atMs: number): object[] {
  const timestamp = new Date(atMs).toISOString();
  return [
    { type: 'assistant', uuid: randomUUID(), timestamp, message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { description: 'digging', run_in_background: true } }] } },
    { type: 'user', uuid: randomUUID(), timestamp, toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'x1' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1', content: 'launched' }] } },
    { type: 'assistant', uuid: randomUUID(), timestamp, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'on it' }] } },
  ];
}

describe('which process a report is of, on a host whose reckoned start times drift', () => {
  afterEach(() => vi.restoreAllMocks());

  /** A window whose running claude reported itself; `pid` null as an older harness does. */
  async function reported(pid: 'running' | 'another' | null): Promise<{ windowId: number; atMs: number }> {
    const windowId = await userWindow(`--resume ${conversation}`, { report: false });
    const running = terminal.starts().at(-1)!.pid;
    const atMs = Date.now();
    const pane = terminal.windowNames().at(-1)!;
    windows().recordClaudeReport(windowId, {
      pane, sessionId: conversation, configDir: claudeDir(), atMs, ...(pid && { pid: pid === 'running' ? running : running + 1_000_000 }),
    });
    return { windowId, atMs };
  }

  it('moves a claude that named its process', async () => {
    const { windowId } = await reported('running');
    shiftStarts(60_000);

    expect(await adoption().preview(windowId, 1)).toMatchObject({ refusal: null });
    await moveAgreeing(windowId);
  });

  it('finds what was started in the background right after it started', async () => {
    const { windowId, atMs } = await reported('running');
    writeRecord(conversation, backgroundAgent(atMs));
    shiftStarts(60_000);

    await expect(move(windowId)).rejects.toMatchObject({ code: 'background_running', details: { tasks: ['digging'] } });
  });

  it('takes nothing from a report of another process, however new', async () => {
    const { windowId } = await reported('another');

    await expect(move(windowId)).rejects.toMatchObject({ code: 'config_dir_unknown' });
  });

  it('refuses an older harness\'s report once the start has drifted past it', async () => {
    const { windowId } = await reported(null);
    shiftStarts(60_000);

    await expect(move(windowId)).rejects.toMatchObject({ code: 'config_dir_unknown' });
  });

  it('looks for background work from an older harness\'s report when that is the earlier', async () => {
    const { windowId, atMs } = await reported(null);
    writeRecord(conversation, backgroundAgent(atMs - 3_500));
    shiftStarts(4_000);

    await expect(move(windowId)).rejects.toMatchObject({ code: 'background_running' });
  });
});

describe('the last thing said that the confirmation shows', () => {
  const said = (content: string, over: object = {}) => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content }, ...over });
  const shown = async () => (await adoption().preview(await userWindow(null), 1)).conversation?.lastMessage;

  it('skips what commands printed, a command\'s own line and a compaction summary', async () => {
    writeRecord(conversation, [
      said('fix the bug'),
      said('<command-name>/compact</command-name>'),
      said('This session is being continued from a previous conversation', { isCompactSummary: true }),
      said('<local-command-stdout>Compacted</local-command-stdout>'),
      said('<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>'),
      said('[Request interrupted by user]'),
    ]);

    expect(await shown()).toBe('fix the bug');
  });

  it('shows a shell command as it was typed', async () => {
    writeRecord(conversation, [said('<bash-input>ls -a</bash-input>'), said('<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>')]);

    expect(await shown()).toBe('! ls -a');
  });
});
