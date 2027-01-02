// A conversation goes between the chat and a terminal, and only one of them writes to it at any time: wherever a step
// fails, one of the two can still open it.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HookHub, type HookedPane } from './testing/cliHooks';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { KeyedMutex } from '../../shared/keyedMutex';
import { sessionKeyFormat } from '../../shared/auth/resolvePrincipal';
import { ConversationHeldError } from '../agents/ConversationGate';
import { SessionKeyService } from '../mcp/SessionKeyService';
import { SqliteSessionKeyRepository } from '../mcp/SqliteSessionKeyRepository';
import { createConversationTools } from '../mcp/conversationTools';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { cliToolsFiles, type CliToolsFor } from './terminal/cliTools';
import type { ConversationTools } from './ConversationTools';
import { ConversationGate } from './ConversationGate';
import type { SessionError } from './Session';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import { TranscriptAgentOutdatedError } from '../transcripts/sources/AgentTranscriptSource';
import { seenToken } from './SessionHandoff';
import { RunnerLink } from './host/RunnerLink';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SessionTerminal } from './terminal/SessionTerminal';
import { FakeTerminal } from './testing/fakeTerminal';
import {
  createFixture, destroyFixture, deliveries, isAlive, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness,
} from './testing/sessionHarness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let terminal: FakeTerminal;
let hub: Harness;
let session: number;
let blocksMisao: () => Promise<boolean>;

beforeEach(async () => {
  fixture = createFixture();
  terminal = new FakeTerminal(fixture);
  blocksMisao = async () => false;
  hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate), appControlBlocksMisao: () => blocksMisao() });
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
const send = (text: string, id: string = randomUUID()) => service().send(session, { id, text, kind: 'typed' });
const finished = () => until(() => !['accepted', 'running'].includes(turns().at(-1)!.state), 'the turn');
const run = async (text: string) => {
  await send(text);
  await finished();
};
const windows = () => new SqliteWindowRepository(hub.db);
/** What a refusal to go back would name as the thing being chosen about. */
const shown = (): string | null => {
  const { cliSessionId, cliConfigDir } = repo().find(session)!;
  return cliSessionId === null ? null : seenToken(cliSessionId, cliConfigDir);
};
/** As the screen does it: an `end` answers the question the hub asked, with what it asked about. */
const toChat = async (end = false, conversation: 'terminal' | 'chat' | null = null, seen: string | null = shown()) => {
  try {
    await handoff().toChat(session, { end, endSeen: null, conversation, seen });
  } catch (err) {
    const { code, details } = err as SessionError;
    if (!end || code !== 'terminal_running') throw err;
    await handoff().toChat(session, { end, endSeen: details.running as string, conversation, seen });
  }
};
const repo = () => new SqliteSessionRepository(hub.db);
const gate = (mutex = new KeyedMutex()) => new ConversationGate({
    sessions: repo(), mutex, claudeCommand: ['claude'], cliTools: terminal.cliTools, certain: async () => true, windowRemade: () => {}, isRunning: async () => terminal.live().length > 0, terminalTarget: () => ({ platform: 'linux', serverType: 'local', ownerType: 'project' }), folder: async () => ({ folder: path.join(fixture.root, '.claude'), named: null, inherited: null, asProgram: false }), conversationExists: async (s) => fs.existsSync(path.join(fixture.fakeStore, `${s.harnessSessionId}.jsonl`)),
  });
/** What the hooks record for a window: the conversation its CLI is in. */
const hook = (windowId: number, conversation: string, configDir = path.join(fixture.root, '.claude')) => (
  windows().updateClaudeSessionByPane('local', windows().findById(windowId)!.tmuxTarget, null, conversation, configDir, false)
);

async function open({ reports = true } = {}): Promise<number> {
  const { windowId } = await handoff().toTerminal(session, false);
  await until(() => terminal.live().length > 0, 'the CLI');
  if (reports) hook(windowId, view().harnessSessionId);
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
      expect(terminal.starts().at(-1)!.argv).toEqual([
        '--resume', harnessSessionId, '--dangerously-skip-permissions', '--model', 'sonnet',
        '--mcp-config', path.join(fixture.root, 'cli-mcp.json'), '--allowedTools', 'mcp__azito__wiki_search',
      ]);
      expect(terminal.starts().at(-1)!.cwd).toBe(fixture.project);
      await expect(send('not from the chat')).rejects.toMatchObject({ code: 'owned_by_terminal' });
      await expect(service().archive(session, false)).rejects.toMatchObject({ code: 'owned_by_terminal' });
      // Asked again: the window it has, and no second CLI.
      await expect(handoff().toTerminal(session, false)).resolves.toEqual({ windowId });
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

  it('makes the key the chat\'s claude had for the hub\'s tools worthless, for good', async () => {
    await run('one');
    // A runner is said to be held whatever happens: what refuses the key is the hand-over itself.
    const keys = new SessionKeyService({
      keys: new SqliteSessionKeyRepository(hub.db), findSession: (id) => repo().find(id), serverExists: () => true, holdsRunner: () => true, isOpening: () => false, now: () => new Date(),
    });
    const key = sessionKeyFormat.parseHeader(`Bearer ${keys.issue(repo().find(session)!, view().runnerInstance)}`)!;
    expect(keys.authenticate(key.subjectId, key.secret)).not.toBeNull();
    await open();
    expect(keys.authenticate(key.subjectId, key.secret)).toBeNull();
    await toChat(true);
    expect(keys.authenticate(key.subjectId, key.secret)).toBeNull();
  });

  it('two devices asking at once get one window and one CLI', async () => {
    const [a, b] = await Promise.all([handoff().toTerminal(session, false), handoff().toTerminal(session, false)]);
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
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code });
    expect(view().owner).toBe('chat');
    expect(terminal.starts()).toEqual([]);
    expect(isAlive(runnerRecord(fixture, session).claudePid)).toBe(true);
  });

  // The window's shell is the user's: what it has set is not what the conversation is kept in.
  it('starts the CLI without a CLAUDE_CONFIG_DIR of the shell, when neither the conversation nor the server names one', async () => {
    await run('one');
    terminal.shellEnv = { CLAUDE_CONFIG_DIR: path.join(fixture.root, 'elsewhere') };
    await open();
    expect(terminal.starts().at(-1)!.configDir).toBeNull();
  });

  it('stays with the chat when the terminal cannot be opened', async () => {
    await run('one');
    terminal.failTyping = true;
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'terminal_failed' });
    expect(view()).toMatchObject({ owner: 'chat', windowId: null });
    expect(windows().findAll()).toEqual([]);
    await run('two');
    expect(turns().at(-1)!.state).toBe('completed');
  });

  it.each([
    ['Windows refuses its program', async () => true, 'app_control_blocked', 'application control'],
    ['it is only not answering', async () => false, 'mux_unavailable', 'not reachable'],
    ['it cannot be told why it does not answer', async () => { throw new Error('no powershell'); }, 'mux_unavailable', 'not reachable'],
  ])('says why when the misao does not answer and %s', async (_name, probe, code, words) => {
    await run('one');
    blocksMisao = probe;
    terminal.openError = new MuxDriverUnavailableError('misao', 'daemon_unreachable');
    // What the hub's own Windows refuses says nothing of an agent's machine.
    const ofHub = hub.serverRepo.findByName('local')!.type === 'local';
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject(
      ofHub ? { code, message: expect.stringContaining(words) } : { code: 'mux_unavailable' },
    );
    expect(view()).toMatchObject({ owner: 'chat', windowId: null });
  });

  it('leaves the terminal to itself when the hub goes back to an earlier version', async () => {
    await run('one');
    await open();
    expect(await hub.sessions.runningWork.find()).toEqual([]);
    await hub.sessions.stopRunners();
    expect(terminal.live()).toHaveLength(1);
  });

  it('keeps a window it could neither start nor close, until the user goes back', async () => {
    await run('one');
    terminal.failTyping = true;
    terminal.failClosing = true;
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'terminal_failed', details: { windowId: expect.any(Number) } });
    expect(view()).toMatchObject({ owner: 'cli', windowId: expect.any(Number) });
    terminal.failClosing = false;
    await toChat(false, 'chat');
    expect(view().owner).toBe('chat');
    expect(terminal.windowNames()).toEqual([]);
    expect(windows().findAll()).toEqual([]);
  });

  it('can go either way when the hub ended between handing over and the window', async () => {
    repo().setOwner(session, 'cli', 'g2-chat-none');
    await open();
    await toChat(true);
    repo().setOwner(session, 'cli', 'g2-chat-none');
    await toChat();
    expect(view().owner).toBe('chat');
    await run('still here');
  });

  it('finds the window a hub made and did not get to write down', async () => {
    await run('one');
    // As the hand-over does: the chat's process is gone before the window is written down.
    process.kill(runnerRecord(fixture, session).pid, 'SIGTERM');
    await until(() => !isAlive(runnerRecord(fixture, session).claudePid), 'the chat process to end');
    repo().setOwner(session, 'cli', 'g2-chat-1-2');
    terminal.openUnrecorded('g2-chat-1-2', `--resume ${view().harnessSessionId}`);
    await until(() => terminal.live().length === 1, 'the CLI');
    hub.close();
    hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate) });
    expect(view().windowId).not.toBeNull();
    hook(view().windowId!, view().harnessSessionId);
    await toChat(true);
    expect(view().owner).toBe('chat');
    expect(terminal.live()).toEqual([]);
  });

  it('ends the chat process only as long as it is doing nothing', async () => {
    await run('one');
    const shutdown = vi.spyOn(RunnerLink.prototype, 'shutdown').mockImplementationOnce(() => {});
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'busy' });
    // Schedules do not keep the chat process from the CLI: only work does.
    expect(shutdown.mock.calls).toEqual([[true, false]]);
    expect(view().owner).toBe('chat');
    shutdown.mockRestore();
  });
});

describe('going back to the chat', () => {
  it('needs no `end` when the CLI was left by hand', async () => {
    await open();
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    await toChat();
    expect(view().owner).toBe('chat');
    expect(terminal.windowNames()).toEqual([]);
  });

  /** Leaves the CLI and runs `line` in the window's shell instead. */
  async function replaceCli(line: string): Promise<string> {
    await open();
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    const [name] = terminal.windowNames();
    terminal.type(name, line);
    return name;
  }

  it('says what else runs in the window, and ends none of it', async () => {
    const mark = path.join(fixture.root, 'still');
    const name = await replaceCli(`sh -c 'sleep 3; touch ${mark}'`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(toChat()).rejects.toMatchObject({ code: 'terminal_running', details: { processes: expect.arrayContaining(['sleep']) } });
    await toChat(true);
    expect(view().owner).toBe('chat');
    expect(terminal.windowNames()).toEqual([name]);
    await until(() => fs.existsSync(mark), 'the other work to finish');
  });

  it('ends nothing for an agreement about what no longer runs there, and says what does', async () => {
    const ask = (endSeen: string | null) => handoff().toChat(session, { end: true, endSeen, conversation: null, seen: shown() });
    await open();
    const first = await ask(null).catch((err: SessionError) => err.details.running as string);
    // The same conversation, in another process than the one that was agreed to.
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    terminal.type(terminal.windowNames()[0], terminal.command(`--resume ${view().harnessSessionId}`));
    await until(() => terminal.live().length === 1, 'the other CLI to start');
    const again = await ask(first as string).catch((err: SessionError) => err.details.running as string);
    expect(again).toEqual(expect.any(String));
    expect(again).not.toBe(first);
    expect(terminal.live()).toHaveLength(1);
    await ask(again as string);
    expect(view().owner).toBe('chat');
  });

  it('takes an agreement for the same claude although other work in the window came and went', async () => {
    await open();
    const ask = (endSeen: string | null) => handoff().toChat(session, { end: true, endSeen, conversation: null, seen: shown() });
    const first = await ask(null).catch((err: SessionError) => err.details.running as string) as string;
    // Something short-lived is in another pane by the time the answer comes.
    const find = SessionTerminal.prototype.find;
    const look = vi.spyOn(SessionTerminal.prototype, 'find').mockImplementation(async function (this: SessionTerminal, ...args) {
      const there = await find.apply(this, args);
      return there && { ...there, others: [...there.others, 'make'] };
    });
    await ask(first);
    look.mockRestore();
    expect(view().owner).toBe('chat');
    expect(terminal.live()).toEqual([]);
    expect(terminal.windowNames()).toHaveLength(1);
  });

  it('takes an agreement for the same claude although its start time is told some seconds off (a corrected clock)', async () => {
    await open();
    const ask = (endSeen: string | null) => handoff().toChat(session, { end: true, endSeen, conversation: null, seen: shown() });
    const first = await ask(null).catch((err: SessionError) => err.details.running as string) as string;
    await ask(first.replace(/-(\d+)$/, (_all, start) => `-${Number(start) - 3000}`));
    expect(view().owner).toBe('chat');
  });

  it('does not take an agreement for another claude that got the same process ID', async () => {
    await open();
    const ask = (endSeen: string | null) => handoff().toChat(session, { end: true, endSeen, conversation: null, seen: shown() });
    const first = await ask(null).catch((err: SessionError) => err.details.running as string) as string;
    const older = first.replace(/-(\d+)$/, (_all, start) => `-${Number(start) - 60_000}`);
    expect(older).not.toBe(first);
    await expect(ask(older)).rejects.toMatchObject({ code: 'terminal_running' });
    expect(terminal.live()).toHaveLength(1);
  });

  it('does not end another claude that took its place, even when asked to end', async () => {
    await replaceCli(terminal.command(''));
    await until(() => terminal.live().length === 1, 'the other claude');
    await expect(toChat(true)).rejects.toMatchObject({ code: 'terminal_occupied' });
    expect(terminal.live()).toHaveLength(1);
    expect(view().owner).toBe('cli');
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
    fs.writeFileSync(path.join(fixture.fakeStore, `${after}.jsonl`), '');
    hook(windowId, after);
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: after } });
    expect(view().owner).toBe('cli');
    expect(terminal.live()).toHaveLength(1);
    await toChat(true, choice);
    expect(view().harnessSessionId).toBe(choice === 'terminal' ? after : before);
    expect(service().detail(session).conversations.map((c) => c.harnessSessionId)).toEqual(choice === 'terminal' ? [before] : []);
  });

  it('reads the conversation taken over from its start, also when the hub ended before it looked at the schedules', async () => {
    await run('one');
    const windowId = await open();
    const after = randomUUID();
    // Longer than the record that was handed over, with the schedule before where that one ended.
    const line = (name: string) => `${JSON.stringify({
      type: 'assistant', uuid: randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: randomUUID(), name, input: {} }] },
    })}\n`;
    fs.writeFileSync(path.join(fixture.fakeStore, `${after}.jsonl`), `${line('CronCreate')}${line('Read').repeat(50)}`);
    hook(windowId, after);
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed' });
    const looking = vi.spyOn(handoff() as unknown as { noteSchedulesOfCli(): Promise<void> }, 'noteSchedulesOfCli')
      .mockRejectedValueOnce(new Error('the hub ended'));
    await expect(toChat(true, 'terminal')).rejects.toThrow('the hub ended');
    looking.mockRestore();
    await toChat(true, 'terminal');
    expect(view()).toMatchObject({ owner: 'chat', harnessSessionId: after, schedulesUnknown: true });
  });

  it('asks again when the CLI moved on while it was being ended, or after the choice was shown', async () => {
    const windowId = await open();
    const [first, second] = [randomUUID(), randomUUID()];
    terminal.beforeClose = () => hook(windowId, first);
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: first } });
    terminal.beforeClose = null;
    expect(view().owner).toBe('cli');
    repo().held();
    await expect(toChat(false, 'chat', seenToken(second, path.join(fixture.root, '.claude')))).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: first } });
    await toChat(false, 'chat');
    expect(view().owner).toBe('chat');
  });

  it('does not take the CLI for the chat\'s conversation when it never said which it is in', async () => {
    await open({ reports: false });
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_unknown' });
    expect(terminal.live()).toHaveLength(1);
    await toChat(true, 'chat');
    expect(view().owner).toBe('chat');
  });

  // As the hooks do it, over the webhook: a /clear in the CLI is followed on every host.
  it('follows a /clear that the CLI\'s hook reports', async () => {
    const windowId = await open({ reports: false });
    const window = windows().findById(windowId)!;
    const [sessionName, windowName] = window.tmuxTarget.split(':');
    const configDir = path.join(fixture.root, '.claude');
    const hooks = new HookHub(hub.db);
    hooks.panes.set('%1', { windowId, ordinal: 1, tmuxTarget: window.tmuxTarget } as never);
    const pane: HookedPane = { mux: 'tmux', serverName: 'local', sessionName, windowName, paneHandle: '%1' };
    await hooks.sessionStart(pane, { sessionId: view().harnessSessionId, configDir });
    const cleared = randomUUID();
    await hooks.sessionStart(pane, { sessionId: cleared, configDir });
    hooks.stop();
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: cleared } });
    await toChat(true, 'terminal');
    expect(view()).toMatchObject({ owner: 'chat', harnessSessionId: cleared, configDir: null });
  });

  it('takes the configuration folder along when only the folder changed', async () => {
    const windowId = await open();
    const same = view().harnessSessionId;
    hook(windowId, same, '/another/config');
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: same } });
    await toChat(true, 'terminal');
    expect(view()).toMatchObject({ harnessSessionId: same, configDir: '/another/config' });
  });

  it('does not assume the folder of a conversation whose CLI did not say it', async () => {
    const windowId = await open({ reports: false });
    windows().update(windowId, { agentSessionId: view().harnessSessionId });
    const same = view().harnessSessionId;
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_unknown', details: { harnessSessionId: same } });
    await expect(toChat(true, 'terminal')).rejects.toMatchObject({ code: 'conversation_unknown' });
    await expect(gate().launching({ ids: [same], windowId }, (held) => held!.launch())).rejects.toMatchObject({ code: 'conversation_unknown' });
    await toChat(true, 'chat');
    expect(view()).toMatchObject({ owner: 'chat', configDir: null });
  });

  it('asks again when only the folder changed after the choice was shown', async () => {
    const windowId = await open();
    const after = view().harnessSessionId;
    hook(windowId, after, '/config-b');
    const asked = await handoff().toChat(session, { end: true, endSeen: null, conversation: null, seen: null }).catch((err: SessionError) => err.details);
    const choice = { end: true, conversation: 'terminal' as const, seen: (asked as { seen: string }).seen };
    const running = await handoff().toChat(session, { ...choice, endSeen: null }).catch((err: SessionError) => err.details.running as string);
    terminal.beforeClose = () => hook(windowId, after, '/config-c');
    await expect(handoff().toChat(session, { ...choice, endSeen: running as string }))
      .rejects.toMatchObject({ code: 'conversation_changed' });
    expect(view()).toMatchObject({ owner: 'cli', configDir: null });
  });

  it('remembers that the conversation the CLI moved to had a file, and does not make it anew when it is gone', async () => {
    const windowId = await open();
    const after = randomUUID();
    const written = path.join(fixture.fakeStore, `${after}.jsonl`);
    fs.writeFileSync(written, '');
    hook(windowId, after);
    const launch = () => gate().launching({ ids: [after], windowId }, async (held) => (await held!.launch()).args.map((arg) => arg.text));
    await expect(launch()).resolves.toContain('--resume');
    fs.rmSync(written);
    await expect(launch()).rejects.toMatchObject({ code: 'conversation_missing' });
    fs.writeFileSync(written, '');
    await toChat(true, 'terminal');
    fs.rmSync(written);
    await expect(send('next')).rejects.toMatchObject({ code: 'conversation_missing' });
  });

  it('looks for the CLI\'s conversation in its own folder, and takes nothing over when that cannot be done', async () => {
    let tooOld = false;
    const folder = path.join(fixture.root, 'another-claude');
    fs.mkdirSync(folder);
    const looked: (string | null)[] = [];
    hub.close();
    hub = await startHarness(fixture, {
      terminal: (db, gate) => terminal.build(db, gate),
      lookingIn: (configDir) => {
        looked.push(configDir);
        if (tooOld && configDir === folder) throw new TranscriptAgentOutdatedError('local');
      },
    });
    const windowId = await open();
    const before = view().harnessSessionId;
    windows().updateClaudeSessionByPane('local', windows().findById(windowId)!.tmuxTarget, null, randomUUID(), folder, true);
    tooOld = true;
    await expect(toChat(true, 'terminal')).rejects.toMatchObject({ code: 'agent_outdated' });
    expect(looked).toContain(folder);
    expect(view()).toMatchObject({ owner: 'cli', harnessSessionId: before, configDir: null });
    tooOld = false;
    await toChat(true, 'terminal');
    expect(view()).toMatchObject({ owner: 'chat', configDir: folder });
  });

  it('takes the configuration folder along with a conversation from another one', async () => {
    const windowId = await open();
    const after = randomUUID();
    const window = windows().findById(windowId)!;
    windows().updateClaudeSessionByPane('local', window.tmuxTarget, null, after, '/another/config', true);
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed' });
    await toChat(true, 'terminal');
    expect(view()).toMatchObject({ harnessSessionId: after, configDir: '/another/config' });
  });
});

describe('the look at the window of a conversation the CLI has', () => {
  it('goes on while the CLI runs, after the hub was restarted', async () => {
    await run('one');
    await open();
    hub.close();
    hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate) });
    expect(repo().find(session)!.windowState).toBeNull();
    terminal.hidden = true;
    await until(() => repo().find(session)!.windowState === 'cli_window_gone', 'the window to be missed', 10_000);
    expect(terminal.live()).toHaveLength(1);
  });
});

describe('a CLI started with its window, when the answer of the making is lost', () => {
  beforeEach(async () => {
    hub.close();
    terminal.asProgram = true;
    hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate) });
  });

  it('stays the CLI\'s, is found again by name, and goes back to the chat', async () => {
    await run('one');
    terminal.loseAnswer = true;
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'terminal_failed' });
    expect(view().owner).toBe('cli');
    await until(() => terminal.live().length === 1, 'the CLI to be running');
    await until(() => view().windowId !== null, 'the window to be found by its name');
    await toChat(true, 'chat');
    expect(view()).toMatchObject({ owner: 'chat', windowId: null });
    expect(terminal.live()).toEqual([]);
    expect(terminal.windowNames()).toEqual([]);
  });

  // On Windows nothing is left in the pane once the CLI has ended: the window must not stay for it.
  it.each(['paneEndsWithCli', 'startedByLingers'] as const)('closes the window once nothing runs in it (%s)', async (how) => {
    terminal[how] = true;
    await run('one');
    await handoff().toTerminal(session, false);
    await until(() => terminal.live().length === 1, 'the CLI to be running');
    await toChat(true, 'chat');
    expect(view()).toMatchObject({ owner: 'chat', windowId: null });
    expect(terminal.windowNames()).toEqual([]);
  });

  it('asks nothing about a window whose CLI was left by the user, and closes it', async () => {
    terminal.paneEndsWithCli = true;
    await run('one');
    await handoff().toTerminal(session, false);
    await until(() => terminal.live().length === 1, 'the CLI to be running');
    process.kill(terminal.live()[0], 'SIGTERM');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    await toChat(false, 'chat');
    expect(terminal.windowNames()).toEqual([]);
  });
});

// The CLI's starts as the hooks send them, over the webhook, to the hub whose conversations are handed back.
describe('what the CLI is in, when the hub could not take it all in', () => {
  let hooks: HookHub;
  let pane: HookedPane;
  const PANE = '%1';
  const configDir = () => path.join(fixture.root, '.claude');
  const written = (id: string) => fs.writeFileSync(path.join(fixture.fakeStore, `${id}.jsonl`), '');

  beforeEach(async () => {
    hub.close();
    hub = await startHarness(fixture, {
      terminal: (db, gate) => terminal.build(db, gate),
      cliStarts: (db) => (hooks = new HookHub(db)).starts,
    });
    await run('one');
  });
  afterEach(() => hooks.stop());

  /** Opened in the CLI, which reported the chat's own conversation. */
  async function opened(): Promise<void> {
    const windowId = await open({ reports: false });
    const window = windows().findById(windowId)!;
    const [sessionName, windowName] = window.tmuxTarget.split(':');
    hooks.panes.set(PANE, { windowId, ordinal: 1, tmuxTarget: window.tmuxTarget } as never);
    pane = { mux: 'tmux', serverName: 'local', sessionName, windowName, paneHandle: PANE };
    await hooks.sessionStart(pane, { sessionId: view().harnessSessionId, configDir: configDir() });
    expect(repo().find(session)!.cliSessionId).toBe(view().harnessSessionId);
  }

  it('goes back without asking when nothing moved on', async () => {
    await opened();
    // Another chat of the same folder, written meanwhile, is not this CLI's doing.
    const other = await newConversation(hub.sessions, fixture);
    written(repo().find(other)!.harnessSessionId);
    await toChat(true);
    expect(view().owner).toBe('chat');
  });

  it('places a /clear it was still looking for before it goes back', async () => {
    await opened();
    const cleared = randomUUID();
    hooks.unasked.add(PANE);
    await hooks.sessionStart(pane, { sessionId: cleared, configDir: configDir() });
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_unknown' });
    expect(terminal.live()).toHaveLength(1);
    hooks.unasked.delete(PANE);
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: cleared } });
    await toChat(true, 'terminal');
    expect(view()).toMatchObject({ owner: 'chat', harnessSessionId: cleared });
  });

  // The files of the recorded one are not where they are looked for: nothing can be said of what else is there.
  it('asks when the recorded conversation, which had a file, is not found', async () => {
    await opened();
    const file = path.join(fixture.fakeStore, `${view().harnessSessionId}.jsonl`);
    fs.renameSync(file, `${file}.elsewhere`);
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_unknown' });
    expect(terminal.live()).toHaveLength(1);
  });

  it('asks only which to go on with after a /clear that has written nothing yet', async () => {
    await opened();
    const cleared = randomUUID();
    await hooks.sessionStart(pane, { sessionId: cleared, configDir: configDir() });
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_changed', details: { harnessSessionId: cleared } });
    await toChat(true, 'terminal');
    expect(view().harnessSessionId).toBe(cleared);
  });

  it('does not ask about a conversation opened in the CLI before anything was said', async () => {
    const fresh = await newConversation(hub.sessions, fixture);
    const { windowId } = await handoff().toTerminal(fresh, false);
    await until(() => terminal.live().length > 0, 'the CLI');
    const window = windows().findById(windowId)!;
    const [sessionName, windowName] = window.tmuxTarget.split(':');
    hooks.panes.set(PANE, { windowId, ordinal: 1, tmuxTarget: window.tmuxTarget } as never);
    const own = repo().find(fresh)!.harnessSessionId;
    await hooks.sessionStart({ mux: 'tmux', serverName: 'local', sessionName, windowName, paneHandle: PANE }, { sessionId: own, configDir: configDir() });
    expect(repo().find(fresh)!.cliSessionId).toBe(own);
    const back = { end: true, conversation: null, seen: null };
    await handoff().toChat(fresh, { ...back, endSeen: null }).catch((err: SessionError) => {
      if (err.code !== 'terminal_running') throw err;
      return handoff().toChat(fresh, { ...back, endSeen: err.details.running as string });
    });
    expect(service().detail(fresh).session.owner).toBe('chat');
  });

  it('gives no key to a window of a step\'s conversation that is made or started again', async () => {
    await opened();
    hub.db.prepare('UPDATE sessions SET for_step = 1 WHERE id = ?').run(session);
    const again = new ConversationGate({
      sessions: repo(), mutex: new KeyedMutex(), claudeCommand: ['claude'], cliTools: terminal.cliTools, isRunning: async () => false,
      terminalTarget: () => ({ platform: 'linux', serverType: 'local', ownerType: 'project' }),
      folder: async () => ({ folder: configDir(), named: null, inherited: null, asProgram: false }), conversationExists: async () => true,
      windowRemade: () => {}, certain: async () => true,
    });
    const target = { ids: [view().harnessSessionId], windowId: view().windowId };
    const [forStep, launch] = await again.launching(target, async (held) => [held!.forStep, await held!.launch()] as const);
    expect(forStep).toBe(true);
    expect(launch.env).toMatchObject({ AZITO_UI_TOKEN: '', AZITO_AGENT_TOKEN: '', AZITO_COMMIT_TRACKED_ONLY: '1' });
  });

  // A hook is sent once: what the CLI did while the hub was away is only in the files.
  it('asks when the folder has a conversation nothing reported, begun after the recorded one', async () => {
    await opened();
    await new Promise((resolve) => setTimeout(resolve, 20));
    written(randomUUID());
    await expect(toChat(true)).rejects.toMatchObject({ code: 'conversation_unknown' });
    expect(terminal.live()).toHaveLength(1);
    // Nor is its window started again with what may be the conversation before.
    const again = new ConversationGate({
      sessions: repo(), mutex: new KeyedMutex(), claudeCommand: ['claude'], cliTools: terminal.cliTools, isRunning: async () => false,
      terminalTarget: () => ({ platform: 'linux', serverType: 'local', ownerType: 'project' }),
      folder: async () => ({ folder: configDir(), named: null, inherited: null, asProgram: false }), conversationExists: async () => true,
      windowRemade: (windowId) => hooks.starts.remade(windowId),
      certain: (current) => hub.sessions.cliCertain(hub.serverRepo.findByName('local')!, current),
    });
    await expect(again.launching({ ids: [view().harnessSessionId], windowId: view().windowId }, (held) => held!.launch()))
      .rejects.toMatchObject({ code: 'conversation_unknown' });
    await toChat(true, 'chat');
    expect(view().owner).toBe('chat');
  });
});

describe('a conversation whose file is gone', () => {
  const forget = () => fs.rmSync(path.join(fixture.fakeStore, `${view().harnessSessionId}.jsonl`));

  it('is not made anew by the chat or in a CLI window: the reason is said', async () => {
    await run('one');
    await service().update(session, { model: 'sonnet' });
    forget();
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'conversation_missing' });
    expect(view().owner).toBe('chat');
    await expect(send('two')).rejects.toMatchObject({ code: 'conversation_missing' });
    expect(terminal.starts()).toEqual([]);
  });
});

describe('the hub\'s tools in the CLI window', () => {
  let keys: SessionKeyService;
  let cliTools: CliToolsFor;

  beforeEach(async () => {
    hub.close();
    let tools: ConversationTools | undefined;
    hub = await startHarness(fixture, {
      terminal: (db, gate) => terminal.build(db, gate),
      tools: (db) => {
        keys = new SessionKeyService({
          keys: new SqliteSessionKeyRepository(db), findSession: (id) => new SqliteSessionRepository(db).find(id), serverExists: () => true,
          holdsRunner: () => true, isOpening: (id) => hub.sessions.isOpening(id), now: () => new Date(),
        });
        tools = createConversationTools(keys, () => ({ url: 'http://127.0.0.1:1', host: '127.0.0.1' }));
        return tools;
      },
    });
    cliTools = cliToolsFiles({
      tools: tools!, root: path.join(fixture.dataDir, 'sessions'), dbGeneration: 2, guard: createSecretFileGuard(process.platform, process.env),
      warn: () => {}, host: () => ({ platform: 'linux', env: {} }), remote: async () => null,
    });
    terminal.cliTools = cliTools;
  });

  const configFile = () => path.join(fixture.dataDir, 'sessions', `g2-${session}`, 'cli-mcp.json');
  const keyIn = (file: string) => {
    const config = JSON.parse(fs.readFileSync(file, 'utf8')) as { mcpServers: { azito: { headers: { Authorization: string } } } };
    return sessionKeyFormat.parseHeader(config.mcpServers.azito.headers.Authorization)!;
  };
  const works = (key: { subjectId: number; secret: string }) => keys.authenticate(key.subjectId, key.secret) !== null;

  it('gives it a key in a file only its owner reads, which is not on the screen, good while the window has the conversation', async () => {
    await run('one');
    await open();
    const key = keyIn(configFile());
    expect(works(key)).toBe(true);
    expect(fs.statSync(configFile()).mode & 0o777).toBe(0o600);
    expect(terminal.typed.join('\n')).toContain(`--mcp-config '${configFile()}' --allowedTools 'mcp__azito__`);
    expect(terminal.typed.join('\n')).not.toContain(key.secret);
    await toChat(true);
    expect(works(key)).toBe(false);
  });

  it('gives a window made again a new key, and the old one stops', async () => {
    const windowId = await open();
    const first = keyIn(configFile());
    await gate().launching({ ids: [view().harnessSessionId], windowId }, (held) => held!.launch());
    expect(works(first)).toBe(false);
    expect(works(keyIn(configFile()))).toBe(true);
  });

  it('is not made anew while the window\'s claude still runs: that one keeps its tools', async () => {
    const windowId = await open();
    const launch = () => gate().launching({ ids: [view().harnessSessionId], windowId }, async (held) => {
      await held!.assertNotRunning();
      return held!.launch();
    });
    const key = keyIn(configFile());
    await expect(launch()).rejects.toMatchObject({ code: 'cli_running' });
    expect(works(key)).toBe(true);
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    await launch();
    expect(works(keyIn(configFile()))).toBe(true);
    expect(works(key)).toBe(false);
  });

  /** Long enough for the periodic look at the windows to have run. */
  const looked = () => new Promise((resolve) => setTimeout(resolve, 200));

  it('is good already while the window is being opened', async () => {
    let during: boolean | null = null;
    terminal.beforeTyping = () => { during = works(keyIn(configFile())); };
    await open();
    expect(during).toBe(true);
  });

  it('is refused while the window sleeps, and good again once the window is seen awake', async () => {
    const windowId = await open();
    const key = keyIn(configFile());
    terminal.hidden = true;
    gate().windowStopped(windowId);
    expect(works(key)).toBe(false);
    terminal.hidden = false;
    await until(() => works(key), 'the key to be good again');
  });

  it('is refused while the window is gone from the mux, and not taken back', async () => {
    await open();
    const key = keyIn(configFile());
    terminal.hidden = true;
    await until(() => !works(key), 'the key to be refused');
    terminal.hidden = false;
    await until(() => works(key), 'the key to be good again');
  });

  it('holds what is done with the window itself back while the window is being made again', async () => {
    const windowId = await open();
    const mutex = new KeyedMutex();
    const order: string[] = [];
    let release = (): void => {};
    const remaking = gate(mutex).launching({ ids: [view().harnessSessionId], windowId }, async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      order.push('made again');
    });
    const sleeping = gate(mutex).exclusiveForWindow(windowId, async () => { order.push('put to sleep'); });
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([remaking, sleeping]);
    expect(order).toEqual(['made again', 'put to sleep']);
    await expect(gate(mutex).exclusiveForWindow(windowId + 100, async () => 'no conversation')).resolves.toBe('no conversation');
  });

  it('goes on while it cannot be told whether the window is there', async () => {
    await open();
    const key = keyIn(configFile());
    terminal.unanswering = true;
    await looked();
    expect(works(key)).toBe(true);
  });

  it('of a window the hub never saw made waits until the window is found, however often it could not be looked for', async () => {
    repo().setOwner(session, 'cli', 'g2-chat-lost');
    repo().setWindowState(session, 'cli_opening');
    terminal.unanswering = true;
    await cliTools(repo().find(session)!);
    const key = keyIn(configFile());
    terminal.openUnrecorded('g2-chat-lost', '--session-id x');
    await looked();
    expect(works(key)).toBe(false);
    expect(repo().find(session)!.windowState).toBe('cli_opening');
    terminal.unanswering = false;
    await until(() => works(key), 'the key to be good');
    expect(repo().find(session)!.windowId).not.toBeNull();
  });

  it('of a window that was never made is refused once that is certain', async () => {
    repo().setOwner(session, 'cli', 'g2-chat-none');
    repo().setWindowState(session, 'cli_opening');
    await until(() => repo().find(session)!.windowState === 'cli_window_gone', 'the window to be looked for');
    await cliTools(repo().find(session)!);
    expect(works(keyIn(configFile()))).toBe(false);
  });

  it('is left out, and the CLI opened all the same, when it cannot be prepared', async () => {
    terminal.cliTools = cliToolsFiles({
      tools: { cliGrant: () => { throw new Error('no address'); }, handedBack: () => {} }, root: path.join(fixture.dataDir, 'sessions'),
      dbGeneration: 2, guard: createSecretFileGuard(process.platform, process.env), warn: () => {}, host: () => ({ platform: 'linux', env: {} }), remote: async () => null,
    });
    await open();
    expect(terminal.starts()).toHaveLength(1);
    expect(terminal.starts()[0].argv).not.toContain('--mcp-config');
  });

  it('stops with the window', async () => {
    const windowId = await open();
    const key = keyIn(configFile());
    windows().remove(windowId);
    expect(works(key)).toBe(false);
  });
});

describe('who may open a conversation', () => {
  
  it.each([
    (id: string) => `claude --resume '${id}'`,
    (id: string) => `claude --resume="${id}" --x`,
    (id: string) => `env X=1 claude -r ${id.toUpperCase()}`,
  ])('is the chat while it holds it, however a command writes the ID', async (command) => {
    expect(() => gate().assert({ command: command(view().harnessSessionId), windowId: null })).toThrow(ConversationHeldError);
    expect(() => gate().assert({ command: command(randomUUID()), windowId: null })).not.toThrow();
  });

  it('is only its own window while a CLI has it, with the conversation\'s permission mode', async () => {
    await service().update(session, { permissionMode: 'default', effort: 'high' });
    const windowId = await open();
    const ids = [view().harnessSessionId];
    expect(() => gate().assert({ ids, windowId: windowId + 1 })).toThrow(/another CLI window/);
    expect(() => gate().assert({ ids, windowId: null })).toThrow(ConversationHeldError);
    const args = await gate().launching({ ids, windowId }, async (held) => (await held!.launch()).args.map((arg) => arg.text));
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'default', '--effort', 'high']));
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('cannot change while what it allowed is being launched', async () => {
    const mutex = new KeyedMutex();
    hub.close();
    hub = await startHarness(fixture, { terminal: (db, gate) => terminal.build(db, gate), mutex });
    const windowId = await open();
    let release = () => {};
    const launching = gate(mutex).launching({ ids: [view().harnessSessionId], windowId }, () => new Promise<void>((resolve) => { release = resolve; }));
    let back = false;
    const returning = toChat(true).then(() => { back = true; });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(back).toBe(false);
    release();
    await Promise.all([launching, returning]);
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

describe('the schedules of a conversation that goes to the CLI', () => {
  /** A line of the record as a CLI writes it when it schedules something. */
  const scheduledInRecord = () => fs.appendFileSync(path.join(fixture.fakeStore, `${view().harnessSessionId}.jsonl`), `${JSON.stringify({
    type: 'assistant', uuid: randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: randomUUID(), name: 'CronCreate', input: {} }] },
  })}\n`);
  const openCli = async () => {
    await handoff().toTerminal(session, false);
    await until(() => terminal.live().length === 1, 'the CLI to be running');
  };

  it('asks before it is handed over', async () => {
    await run('cron:3600000');
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'schedules_active', details: { schedules: ['job 3600000'] } });
    expect(view().owner).toBe('chat');
    await handoff().toTerminal(session, true);
    expect(view().owner).toBe('cli');
    // Before any message: the list is not gone just because no runner is there.
    await until(() => terminal.live().length === 1, 'the CLI to be running');
    await toChat(true, 'chat');
    expect(view()).toMatchObject({ owner: 'chat', schedulesUnknown: true });
  });

  it('are said to have stopped when the CLI could not be opened after the chat\'s process was ended', async () => {
    await run('cron:3600000');
    terminal.failTyping = true;
    await expect(handoff().toTerminal(session, true)).rejects.toMatchObject({ code: 'terminal_failed' });
    expect(view()).toMatchObject({ owner: 'chat', schedulesUnknown: true });
    expect(turns().at(-1)!.notices).toContainEqual({ kind: 'schedules_stopped' });
  });

  it('are looked for in the record when the window cannot be made a second time', async () => {
    await run('one');
    await openCli();
    scheduledInRecord();
    for (const pid of terminal.live()) process.kill(pid, 'SIGKILL');
    await until(() => terminal.live().length === 0, 'the CLI to end');
    terminal.hidden = true;
    terminal.failTyping = true;
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'terminal_failed' });
    expect(view().schedulesUnknown).toBe(true);
  });

  it('are not known after a CronCreate in the CLI, until the agent lists what it has', async () => {
    await run('one');
    await openCli();
    scheduledInRecord();
    await toChat(true, 'chat');
    expect(view()).toMatchObject({ owner: 'chat', schedules: [], schedulesUnknown: true });
    await expect(handoff().toTerminal(session, false)).rejects.toMatchObject({ code: 'schedules_active', details: { schedules: [] } });
    await expect(service().archive(session, false)).rejects.toMatchObject({ code: 'schedules_active' });

    await run('two');
    // The runner has it now; the hub's own note is done with.
    expect(repo().find(session)!.schedulesUnknown).toBe(false);
    expect(view().schedulesUnknown).toBe(true);
    await run('cron-list');
    expect(view().schedulesUnknown).toBe(false);
  });

  it('are looked for from the start when an earlier version took another conversation into the CLI', async () => {
    await run('one');
    await openCli();
    const before = view().harnessSessionId;
    const after = randomUUID();
    const line = (name: string) => `${JSON.stringify({
      type: 'assistant', uuid: randomUUID(), message: { role: 'assistant', content: [{ type: 'tool_use', id: randomUUID(), name, input: {} }] },
    })}\n`;
    // Longer than the record that was handed over, with the schedule before where that one ended.
    fs.writeFileSync(path.join(fixture.fakeStore, `${after}.jsonl`), `${line('CronCreate')}${line('Read').repeat(50)}`);
    // As v0.14.0-rc.6 writes `/clear`: it does not know where the CLI began, which stays as it was.
    hub.db.prepare('INSERT INTO session_conversations (session_id, harness_session_id) VALUES (?, ?)').run(session, before);
    hub.db.prepare('UPDATE sessions SET harness_session_id = ? WHERE id = ?').run(after, session);
    await toChat(true, 'chat');
    expect(view()).toMatchObject({ owner: 'chat', harnessSessionId: after, schedulesUnknown: true });
  });

  it('are none when only what was there before the handover made one', async () => {
    await run('one');
    scheduledInRecord();
    await openCli();
    await toChat(true, 'chat');
    expect(view()).toMatchObject({ owner: 'chat', schedulesUnknown: false });
  });

  it('are not known when where the CLI began is not known', async () => {
    await run('one');
    await openCli();
    repo().setCliRecordOffset(session, null, repo().find(session)!);
    await toChat(true, 'chat');
    expect(view().schedulesUnknown).toBe(true);
  });
});
