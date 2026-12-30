// What was written to and from a window's number when its conversation is moved into a chat: the real ledger, dispatcher
// and `AdoptWindow` together.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatWindowId } from '@azito/shared';
import { ChatNoticeCarrier } from '../messages/ChatNoticeCarrier';
import { createReferenceComposer } from '../messages/conversationReferences';
import { Conversations } from '../messages/Conversations';
import { MessageDispatcher } from '../messages/MessageDispatcher';
import { MessageService } from '../messages/MessageService';
import { NoticeRouter } from '../messages/NoticeRouter';
import { SqliteMessageRepository } from '../messages/SqliteMessageRepository';
import { TerminalCarrier } from '../messages/TerminalCarrier';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import type { MoveRequest } from './AdoptWindow';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { FakeTerminal } from './testing/fakeTerminal';
import { createFixture, destroyFixture, newConversation, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';
import type { SessionError } from './Session';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let terminal: FakeTerminal;
let hub: Harness;
let conversation: string;
let conversations: Conversations;
let repo: SqliteMessageRepository;
let messages: MessageService;
let dispatcher: MessageDispatcher;
/** The chat that writes with the window's conversation. */
let peer: { id: number; number: string };
/** Notices handed to a terminal's `claude`. */
let woken: string[];

beforeEach(async () => {
  fixture = createFixture();
  terminal = new FakeTerminal(fixture);
  hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate) });
  await hub.sessions.service.trust(1, 'local', fixture.project);
  conversations = new Conversations(hub.db, 'linux');
  repo = new SqliteMessageRepository(hub.db);
  messages = new MessageService({ repo, conversations, nudge: () => {}, listSessions: () => [] });
  woken = [];
  const unused = { wake: async () => ({ outcome: 'later' as const, reason: 'unused' }) };
  dispatcher = new MessageDispatcher({
    repo, conversations, warn: () => {}, retryMs: 0,
    carrier: new NoticeRouter({
      conversations,
      isMoving: (windowId) => hub.sessions.adoption.isMoving(windowId),
      chat: new ChatNoticeCarrier({ conversations, sessions: () => hub.sessions.service, warn: () => {} }),
      terminal: new TerminalCarrier({
        conversations, warn: () => {}, chatOutcome: () => null,
        wakers: {
          claude_socket: { wake: async ({ message, commit }) => { woken.push(message.id); commit(); return { outcome: 'delivered' }; } },
          codex_queue: unused,
        },
      }),
    }),
  });
  const id = await newConversation(hub.sessions, fixture);
  peer = { id, number: formatWindowId(hub.sessions.service.detail(id).session.number) };
  messages.setEnabled(peer.number, true);
  conversation = randomUUID();
  writeRecord(conversation);
});

afterEach(async () => {
  dispatcher.stop();
  vi.restoreAllMocks();
  hub.close();
  terminal.destroy();
  await destroyFixture(fixture);
});

const windows = () => new SqliteWindowRepository(hub.db);
const rows = () => new SqliteSessionRepository(hub.db).list({ archived: false }).filter((row) => row.id !== peer.id);
const request: MoveRequest = { projectId: 1, permissionMode: 'bypassPermissions', end: false, endSeen: null, conversation: null, seen: null, draft: null };
const move = (windowId: number) => hub.sessions.adoption.move(windowId, request);
const chatNumber = (id: number) => formatWindowId(hub.sessions.service.detail(id).session.number);
const ledger = () => hub.db.prepare('SELECT id, from_number, to_number, requested_to_number, state FROM conversation_messages ORDER BY rowid').all();
const enabled = (windowId: number) => windows().findById(windowId)!.messagingEnabled;

function writeRecord(id: string): void {
  const at = new Date().toISOString();
  const lines = [
    { type: 'user', uuid: randomUUID(), cwd: fixture.project, sessionId: id, timestamp: at, message: { role: 'user', content: 'hello' } },
    { type: 'assistant', uuid: randomUUID(), cwd: fixture.project, sessionId: id, timestamp: at, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] } },
  ];
  fs.writeFileSync(path.join(fixture.fakeStore, `${id}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
}

/** A window with messaging on whose `claude` has been ended; `before` leaves something else running in it. */
async function userWindow(before = ''): Promise<{ windowId: number; number: string }> {
  const name = `user-${randomUUID().slice(0, 8)}`;
  await terminal.openUserWindow(name);
  const windowId = windows().add({
    ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: `work:${name}`,
    muxRef: { kind: 'tmux', workspace: 'work', window: name }, label: 'mine', isPrimary: false, windowType: 'agent', workerType: 'claude',
    workerModel: null, agentSessionId: conversation, launchCommand: null, workingDirectory: fixture.project, paneLayout: null, sleeping: false,
  });
  windows().recordClaudeReport(windowId, { pane: name, sessionId: conversation, configDir: path.join(fixture.root, '.claude'), atMs: Date.now() });
  if (before) terminal.type(name, before);
  messages.setEnabled(formatWindowId(windowId), true);
  return { windowId, number: formatWindowId(windowId) };
}

const state = (id: string) => repo.findById(id)!.state;
const kickUntilNotified = async (id: string) => {
  await until(() => { void dispatcher.kick(); return state(id) !== 'pending'; }, 'the notice');
  expect(state(id)).toBe('notified');
};

describe('messages of a conversation moved from a window into a chat', () => {
  it('are the chat\'s: delivered, listed, answered, and the old number leads to it', async () => {
    const window = await userWindow();
    const asked = messages.sendByNumber(window.number, { id: randomUUID(), to: peer.number, text: 'a question' });
    const answer = messages.sendByNumber(peer.number, { to: window.number, text: 'waiting for you' });

    const id = await move(window.windowId);
    const number = chatNumber(id);

    expect(conversations.isEnabled(conversations.resolveSession(id)!)).toBe(true);
    expect(hub.sessions.service.detail(id).session.formerNumbers).toEqual([window.windowId]);
    expect(messages.inbox(number).map((item) => item.id)).toEqual([answer.id]);
    expect(messages.inbox(window.number).map((item) => item.id)).toEqual([answer.id]);
    await kickUntilNotified(answer.id);
    expect(messages.read(id, answer.id).text).toBe('waiting for you');
    expect(messages.reply(id, answer.id, { text: 'here' }).state).toBe('pending');
    expect(messages.list(number).map((item) => item.from.number)).toContain(number);
    // Sent again under the same ID, as it was first written: still that one message.
    expect(messages.sendByNumber(window.number, { id: asked.id, to: peer.number, text: 'a question' }).created).toBe(false);
    expect(messages.send(peer.id, { to: window.number, text: 'to the old number' }).state).toBe('pending');
    expect(ledger().at(-1)).toMatchObject({ to_number: conversations.resolveSession(id)!.number, requested_to_number: window.windowId });
    const composed = createReferenceComposer({
      conversations, isWindowSleeping: () => false, isWindowWorking: () => false, chatActivity: () => 'idle',
    })(`ask @${window.number}`, { sessionId: peer.id });
    expect(composed).toMatchObject({ text: expect.stringContaining(number) });
  });

  it('are as they were when the move is refused, those sent during it too', async () => {
    const window = await userWindow();
    messages.sendByNumber(window.number, { to: peer.number, text: 'from the window' });
    const before = ledger();
    let during = '';
    vi.spyOn(hub.sessions.handoff, 'toChat').mockImplementation(async () => {
      during = messages.send(peer.id, { to: window.number, text: 'while it moves' }).id;
      throw new Error('it cannot be taken');
    });

    await expect(move(window.windowId)).rejects.toThrow('it cannot be taken');

    expect(rows()).toEqual([]);
    expect(ledger()).toEqual([...before, { id: during, from_number: expect.any(Number), to_number: window.windowId, requested_to_number: window.windowId, state: 'pending' }]);
    expect(enabled(window.windowId)).toBe(true);
    expect(hub.sessions.adoption.isMoving(window.windowId)).toBe(false);
  });

  it('wait while it moves, and arrive after', async () => {
    const window = await userWindow();
    const toChat = hub.sessions.handoff.toChat.bind(hub.sessions.handoff);
    let sent = '';
    vi.spyOn(hub.sessions.handoff, 'toChat').mockImplementation(async (...args) => {
      sent = messages.send(peer.id, { to: window.number, text: 'while it moves' }).id;
      await dispatcher.kick();
      expect(repo.findById(sent)).toMatchObject({ state: 'pending', reason: 'conversation_moving' });
      return toChat(...args);
    });

    await move(window.windowId);

    await kickUntilNotified(sent);
    expect(woken).toEqual([]);
  });

  it('go to the chat while the window stays, which is nobody\'s number any more', async () => {
    const window = await userWindow('sleep 60 &');
    const running = await move(window.windowId).catch((err: SessionError) => err.details.running as string) as string;
    const id = await hub.sessions.adoption.move(window.windowId, { ...request, end: true, endSeen: running });

    expect(windows().findById(window.windowId)).toBeDefined();
    expect(() => messages.whoami(window.windowId)).toThrow(`moved to the chat ${chatNumber(id)}`);
    expect(messages.peers(peer.id).map((each) => each.number)).not.toContain(window.number);
    const written = createReferenceComposer({
      conversations, isWindowSleeping: () => false, isWindowWorking: () => false, chatActivity: () => 'idle',
    })(`ask @${chatNumber(id)}`, { windowId: window.windowId });
    expect(JSON.stringify(written)).not.toContain('self');
    const sent = messages.send(peer.id, { to: window.number, text: 'still there?' });
    expect(repo.findById(sent.id)!.toNumber).toBe(conversations.resolveSession(id)!.number);
  });

  it('turn the window\'s own messaging off, and offer none on its screen', async () => {
    const window = await userWindow('sleep 60 &');
    messages.sendByNumber(window.number, { to: peer.number, text: 'before' });
    const running = await move(window.windowId).catch((err: SessionError) => err.details.running as string) as string;
    expect(enabled(window.windowId)).toBe(true);

    await hub.sessions.adoption.move(window.windowId, { ...request, end: true, endSeen: running });

    expect(enabled(window.windowId)).toBe(false);
    expect(messages.overview(window.number, new Date(0).toISOString())).toMatchObject({ available: false, enabled: false, peers: [] });
    expect(() => messages.setEnabled(window.number, false)).toThrow('moved to the chat');
  });

  it.each(['is moved', 'stays in the CLI after it failed', 'is refused'] as const)(
    'keep naming the first chat while a second conversation of the window %s',
    async (outcome) => {
      const window = await userWindow('sleep 60 &');
      const running = await move(window.windowId).catch((err: SessionError) => err.details.running as string) as string;
      const first = await hub.sessions.adoption.move(window.windowId, { ...request, end: true, endSeen: running });
      const firstNumber = conversations.resolveSession(first)!.number;
      const early = messages.send(peer.id, { to: window.number, text: 'to the first' });
      const name = windows().findById(window.windowId)!.tmuxTarget.split(':')[1];
      conversation = randomUUID();
      writeRecord(conversation);
      windows().update(window.windowId, { agentSessionId: conversation });
      windows().recordClaudeReport(window.windowId, { pane: name, sessionId: conversation, configDir: path.join(fixture.root, '.claude'), atMs: Date.now() });
      const listed = await move(window.windowId).catch((err: SessionError) => err.details.running as string) as string;
      let during = '';
      const toChat = hub.sessions.handoff.toChat.bind(hub.sessions.handoff);
      vi.spyOn(hub.sessions.handoff, 'toChat').mockImplementation(async (id, back) => {
        during = messages.send(peer.id, { to: window.number, text: 'while the second moves' }).id;
        if (outcome === 'is moved') return toChat(id, back);
        if (outcome === 'stays in the CLI after it failed') back.ending!();
        throw new Error('it cannot be taken');
      });

      const moved = hub.sessions.adoption.move(window.windowId, { ...request, end: true, endSeen: listed });

      if (outcome === 'is moved') await moved;
      else await expect(moved).rejects.toThrow();
      for (const id of [early.id, during]) expect(repo.findById(id)!.toNumber).toBe(firstNumber);
      expect(conversations.resolveNumber(window.windowId)).toMatchObject({ id: first });
      expect(messages.inbox(formatWindowId(firstNumber)).map((item) => item.id)).toEqual(expect.arrayContaining([early.id, during]));
      expect(enabled(window.windowId)).toBe(false);
      expect(rows()).toHaveLength(outcome === 'is refused' ? 1 : 2);
      // What is written in the window's chat from now on was written to the chat that was in it last.
      const left = (id: number) => hub.sessions.service.detail(id).session.leftWindows;
      const second = rows().find((row) => row.id !== first);
      expect([left(first), second && left(second.id)]).toEqual(second ? [[], [window.windowId]] : [[window.windowId], undefined]);
    },
  );

  it('keep their numbers through the CLI and back, a fork and the archive', async () => {
    const window = await userWindow('sleep 60 &');
    const running = await move(window.windowId).catch((err: SessionError) => err.details.running as string) as string;
    const id = await hub.sessions.adoption.move(window.windowId, { ...request, end: true, endSeen: running });
    const chat = () => conversations.resolveSession(id)!.number;

    const cli = await hub.sessions.handoff.toTerminal(id, false);
    expect(conversations.resolveNumber(cli.windowId)).toMatchObject({ id, number: chat() });
    expect(messages.whoami(cli.windowId).number).toBe(formatWindowId(chat()));
    // The window left open still records the conversation: that does not make the CLI's window ambiguous.
    const toCli = messages.send(peer.id, { to: window.number, text: 'in the CLI' });
    await kickUntilNotified(toCli.id);
    expect(woken).toEqual([toCli.id]);

    const back = { end: false, endSeen: null, conversation: null, seen: null };
    const listed = await hub.sessions.handoff.toChat(id, back).catch((err: SessionError) => err.details.running as string);
    if (typeof listed === 'string') await hub.sessions.handoff.toChat(id, { ...back, end: true, endSeen: listed });
    for (const old of [window.windowId, cli.windowId]) expect(conversations.resolveNumber(old)).toMatchObject({ id });

    const sessions = new SqliteSessionRepository(hub.db);
    const fork = sessions.createFork(
      { taskId: null, projectId: 1, serverName: 'local', harness: 'claude', harnessSessionId: randomUUID(), cwd: fixture.project, configDir: null, model: null, effort: null, permissionMode: 'default' },
      { forkedFromSessionId: id, requestId: randomUUID(), source: { number: chat(), title: null, harnessSessionId: conversation, entryUuid: randomUUID() } as never, title: null, schedulesUnknown: false },
    );
    expect(sessions.forwardedWindowsOf(fork.id)).toEqual([]);
    expect(conversations.resolveNumber(window.windowId)).toMatchObject({ id });

    sessions.archive(id);
    expect(() => messages.send(peer.id, { to: window.number, text: 'too late' })).toThrow('No such conversation');
  });
});
