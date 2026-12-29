import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { noticeText, terminalNoticeText } from '@azito/shared';
import { CLAUDE_MESSAGING_SETTINGS } from '../agents/claude/launchCommand';
import { terminalNoticeLine, type ConversationMessage } from './ConversationMessage';
import { ClaudeSocketWaker, type ClaudeSocketWakerDeps } from './ClaudeSocketWaker';
import { TerminalCarrier, type TerminalWaker } from './TerminalCarrier';
import type { CarryOutcome } from './MessageDispatcher';
import { Conversations } from './Conversations';

let db: SqliteDatabase;
let temp: string;
let configDir: string;
let stats: Map<number, { kind: 'ok'; stat: { state: string; startTime: string } } | { kind: 'missing' } | { kind: 'unverified' }>;
let warnings: string[];
let servers: net.Server[];

const PROCESS_START = '123456789';

function message(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  const id = randomUUID();
  return {
    id, threadId: id, replyTo: null, fromNumber: 999, toNumber: 50, requestedToNumber: 50, fromName: 'W-999',
    body: 'private body', noticeId: randomUUID(), state: 'pending', reason: null, createdAt: new Date().toISOString(),
    notifiedAt: null, notifiedVia: null, readAt: null, ...overrides,
  };
}

function makeWindow(options: { id?: number; workerType?: string | null; enabled?: boolean; server?: string; sessionId?: string | null; configDir?: string | null; ownerType?: string } = {}): number {
  const id = options.id ?? 50;
  const taskId = options.ownerType === 'task'
    ? Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid)
    : null;
  db.prepare(`
    INSERT INTO windows (id, owner_type, project_id, task_id, server_name, tmux_target, label, window_type, worker_type,
                         messaging_enabled, agent_session_id, claude_config_dir)
    VALUES (?, ?, ?, ?, ?, ?, 'Term', 'agent', ?, ?, ?, ?)
  `).run(
    id, options.ownerType ?? 'project', taskId === null ? 1 : null, taskId, options.server ?? 'local', `m:${id}`, options.workerType === undefined ? 'claude' : options.workerType,
    options.enabled === false ? 0 : 1, options.sessionId === undefined ? 'session-window' : options.sessionId,
    options.configDir === undefined ? configDir : options.configDir,
  );
  return id;
}

function writeRecord(name: string, record: unknown): void {
  fs.mkdirSync(path.join(configDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'sessions', name), JSON.stringify(record));
}

function socketPathFor(pid: number): string {
  return path.join(temp, 'cc-socks', `${pid}.sock`);
}

async function listen(pid: number, onLine?: (line: string) => void): Promise<{ socketPath: string; received: string[] }> {
  const socketPath = socketPathFor(pid);
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  const received: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => { buffer += chunk; });
    socket.on('end', () => {
      received.push(buffer);
      onLine?.(buffer);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  servers.push(server);
  return { socketPath, received };
}

function waitFor(check: () => boolean, ms = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) return resolve();
      if (Date.now() > deadline) return reject(new Error('timed out waiting for the socket line'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

type CarrierOptions = Partial<ClaudeSocketWakerDeps> & {
  conversations?: Conversations;
  chatOutcome?: (noticeId: string) => CarryOutcome | null;
  readCommand?: (messageId: string) => string | null;
  codexQueue?: TerminalWaker;
};

function carrier(options: CarrierOptions = {}): TerminalCarrier {
  const { conversations, chatOutcome, readCommand, codexQueue, ...wakerOptions } = options;
  const codexQueueWaker: TerminalWaker = codexQueue ?? { wake: async () => ({ outcome: 'later', reason: 'terminal_not_supported' }) };
  return new TerminalCarrier({
    conversations: conversations ?? new Conversations(db, 'linux'),
    wakers: {
      claude_socket: new ClaudeSocketWaker({
        homeDir: temp,
        envConfigDir: null,
        platform: 'linux',
        uid: process.getuid?.() ?? null,
        timeoutMs: 200,
        readProcessStat: (pid) => stats.get(pid) ?? { kind: 'missing' },
        readCommandLine: () => ['claude', '--settings', CLAUDE_MESSAGING_SETTINGS],
        ...wakerOptions,
      }),
      codex_queue: codexQueueWaker,
    },
    warn: (m) => warnings.push(m),
    chatOutcome: chatOutcome ?? (() => null),
    ...(readCommand ? { readCommand } : {}),
  });
}

function register(pid: number, record: Record<string, unknown>): void {
  stats.set(pid, { kind: 'ok', stat: { state: 'S', startTime: PROCESS_START } });
  writeRecord(`${pid}.json`, { pid, sessionId: 'session-window', procStart: PROCESS_START, ...record });
}

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-terminal-carrier-'));
  configDir = path.join(temp, 'config');
  stats = new Map();
  warnings = [];
  servers = [];
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  fs.rmSync(temp, { recursive: true, force: true });
  db.close();
});

/** These open the UNIX socket Claude Code listens on. On Windows the carrier refuses before it looks for one (`targets` below). */
const describeWithSockets = describe.skipIf(process.platform === 'win32');

describeWithSockets('TerminalCarrier delivery', () => {
  it('writes one JSON line with the terminal notice and never the body, then returns delivered', async () => {
    makeWindow();
    const { socketPath, received } = await listen(101);
    register(101, { messagingSocketPath: socketPath });
    const m = message({ toNumber: 50, fromNumber: 999 });
    expect(await carrier().carry(m)).toEqual({ outcome: 'delivered', terminal: true });
    await waitFor(() => received.length === 1);
    const raw = received[0];
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(raw)).toEqual({
      type: 'user', msg_id: m.noticeId, uuid: m.noticeId, priority: 'next',
      message: { role: 'user', content: terminalNoticeText(999, m.id) },
    });
    expect(raw).not.toContain('private body');
    expect(raw).not.toContain('CLAUDE_CODE_MESSAGING_TOKEN');
    expect(raw).toBe(terminalNoticeLine(m.noticeId, terminalNoticeText(999, m.id)));
  });

  it.each([
    ['without the setting (opened before messaging was turned on)', ['claude', '--resume', 'x'], 'restart_needed'],
    ['with other settings of its own (opening it again would not help)', ['claude', '--settings={"model":"opus"}'], 'own_settings'],
    ['with a settings file of its own', ['claude', '--settings', '/tmp/s.json'], 'own_settings'],
    ['with arguments that cannot be read', null, 'claude_not_verified'],
  ])('writes nothing to a claude started %s', async (_name, args, reason) => {
    makeWindow();
    const { socketPath, received } = await listen(103);
    register(103, { messagingSocketPath: socketPath });
    expect(await carrier({ readCommandLine: () => args }).carry(message({ toNumber: 50 }))).toEqual({ outcome: 'later', reason });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toEqual([]);
  });

  it('keeps the MCP notice for a chat opened in the CLI, using its CLI conversation ID and config folder', async () => {
    const sessions = new SqliteSessionRepository(db);
    const session = sessions.create({
      projectId: 1, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: 'harness-id', cwd: '/tmp',
      configDir: null, model: null, effort: null, permissionMode: 'default',
    });
    db.prepare('INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled) VALUES (77, ?, 1, ?, ?, ?, ?, ?, 1)')
      .run('project', 'local', 'm:77', 'CLI', 'agent', 'claude');
    db.prepare('UPDATE sessions SET window_id = ?, cli_session_id = ?, cli_config_dir = ?, messaging_enabled = 1 WHERE id = ?')
      .run(77, 'cli-id', configDir, session.id);
    const { socketPath, received } = await listen(102);
    register(102, { sessionId: 'cli-id', messagingSocketPath: socketPath });
    const m = message({ toNumber: session.number });
    expect(await carrier().carry(m)).toEqual({ outcome: 'delivered', terminal: true });
    await waitFor(() => received.length === 1);
    expect(JSON.parse(received[0]).message.content).toBe(noticeText(999, m.id));
    expect(received[0]).not.toContain('azito-message.mjs');
    expect(received[0]).not.toContain('private body');
  });
});

describeWithSockets('TerminalCarrier candidates', () => {
  it('does not guess another conversation in the same folder; a different port or missing record stays claude_not_running', async () => {
    makeWindow();
    const { socketPath } = await listen(103);
    register(103, { sessionId: 'another-conversation', messagingSocketPath: socketPath });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_running' });
  });

  it('skips a stale start time (PID reused) and a stopped process', async () => {
    makeWindow();
    const { socketPath } = await listen(104);
    register(104, { procStart: '999', messagingSocketPath: socketPath });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_running' });
    const stat = stats.get(104);
    if (stat?.kind !== 'ok') throw new Error('expected an ok stat');
    stat.stat.state = 'T';
    stat.stat.startTime = PROCESS_START;
    writeRecord('104.json', { pid: 104, sessionId: 'session-window', procStart: PROCESS_START, messagingSocketPath: socketPath });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_running' });
  });

  it('does not use a record whose start time cannot be verified', async () => {
    makeWindow();
    const { socketPath } = await listen(105);
    writeRecord('105.json', { pid: 105, sessionId: 'session-window', messagingSocketPath: socketPath });
    stats.set(105, { kind: 'ok', stat: { state: 'S', startTime: PROCESS_START } });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_verified' });
    stats.set(105, { kind: 'unverified' });
    writeRecord('105.json', { pid: 105, sessionId: 'session-window', procStart: PROCESS_START, messagingSocketPath: socketPath });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_verified' });
    expect(await carrier({ platform: 'darwin' }).carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_verified' });
  });

  it('refuses two live conversations with the same ID as session_ambiguous', async () => {
    makeWindow();
    const a = await listen(106);
    const b = await listen(107);
    register(106, { messagingSocketPath: a.socketPath });
    register(107, { messagingSocketPath: b.socketPath });
    stats.set(107, { kind: 'ok', stat: { state: 'S', startTime: PROCESS_START } });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'session_ambiguous' });
  });

  it('skips broken, partial, oversized and symlinked records', async () => {
    makeWindow();
    const { socketPath } = await listen(108);
    fs.mkdirSync(path.join(configDir, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(configDir, 'sessions', 'broken.json'), '{"pid":');
    fs.writeFileSync(path.join(configDir, 'sessions', 'oversized.json'),
      JSON.stringify({ pid: 108, sessionId: 'session-window', procStart: PROCESS_START, messagingSocketPath: socketPath, pad: 'x'.repeat(70_000) }));
    const real = path.join(temp, 'real-record.json');
    fs.writeFileSync(real, JSON.stringify({ pid: 108, sessionId: 'session-window', procStart: PROCESS_START, messagingSocketPath: socketPath }));
    fs.symlinkSync(real, path.join(configDir, 'sessions', '108.json'));
    stats.set(108, { kind: 'ok', stat: { state: 'S', startTime: PROCESS_START } });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_running' });
  });

  it('checks that the socket and its folder belong to this user', async () => {
    makeWindow();
    const { socketPath } = await listen(109);
    register(109, { messagingSocketPath: socketPath });
    const uid = process.getuid?.() ?? 0;
    expect(await carrier({ uid: uid + 1 }).carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_verified' });
    const notSocket = path.join(temp, 'not-a-socket');
    fs.writeFileSync(notSocket, '');
    writeRecord('109.json', { pid: 109, sessionId: 'session-window', procStart: PROCESS_START, messagingSocketPath: notSocket });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_verified' });
    writeRecord('109.json', { pid: 109, sessionId: 'session-window', procStart: PROCESS_START, messagingSocketPath: path.join(temp, 'gone.sock') });
    expect(await carrier().carry(message())).toEqual({ outcome: 'later', reason: 'claude_not_running' });
  });
});

describeWithSockets('TerminalCarrier delivery ledger and terminal rules', () => {
  it('records the ledger before writing, and writes nothing when the record fails', async () => {
    makeWindow();
    const { socketPath } = await listen(123);
    register(123, { messagingSocketPath: socketPath });
    const order: string[] = [];
    const failed = fakeSocket(() => order.push('end'));
    let key = 0;
    const c = carrier({ connect: () => failed as unknown as net.Socket });
    const m = message();
    const outcome = c.carry(m, { commit: (via) => { order.push(`commit:${via}`); return false; } });
    await waitFor(() => failed.listenerCount('error') > 0);
    failed.emit('connect');
    expect(await outcome).toEqual({ outcome: 'later', reason: 'ledger_error' });
    expect(order).toEqual(['commit:terminal']);

    const ok = fakeSocket(() => order.push('end'));
    const committing = carrier({ connect: () => ok as unknown as net.Socket });
    const second = committing.carry(message(), { commit: (via) => { order.push(`commit:${via}`); return true; } });
    await waitFor(() => ok.listenerCount('error') > 0);
    ok.emit('connect');
    expect(order).toEqual(['commit:terminal', 'commit:terminal', 'end']);
    expect(ok.ended).toHaveLength(1);
    ok.emit('error', Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    expect(await second).toEqual({ outcome: 'delivered', terminal: true });
  });

  it('treats a throwing ledger commit as failed and does not write', async () => {
    makeWindow();
    const { socketPath } = await listen(124);
    register(124, { messagingSocketPath: socketPath });
    const fake = fakeSocket();
    const c = carrier({ connect: () => fake as unknown as net.Socket });
    const outcome = c.carry(message(), { commit: () => { throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }); } });
    await waitFor(() => fake.listenerCount('error') > 0);
    fake.emit('connect');
    expect(await outcome).toEqual({ outcome: 'later', reason: 'ledger_error' });
    expect(fake.ended).toEqual([]);
    expect(fake.destroyed).toBe(true);
  });

  it('does not connect or write when the chat already received the notice, and records it as chat', async () => {
    makeWindow();
    let connects = 0;
    const commits: string[] = [];
    const m = message();
    const c = carrier({ chatOutcome: () => ({ outcome: 'delivered' }), connect: () => { connects++; throw new Error('must not connect'); } });
    expect(await c.carry(m, { commit: (via) => { commits.push(via); return true; } })).toEqual({ outcome: 'delivered' });
    expect(commits).toEqual(['chat']);
    expect(connects).toBe(0);
    expect(await c.carry(message(), { commit: () => false })).toEqual({ outcome: 'later', reason: 'ledger_error' });
  });

  it('keeps what became of a notice in the chat when that is unknown or still open, and writes nothing', async () => {
    makeWindow();
    const connect = () => { throw new Error('must not connect'); };
    for (const chat of [{ outcome: 'failed', reason: 'delivery_unknown: runner_gone' }, { outcome: 'later', reason: 'not_delivered_yet' }] as const) {
      expect(await carrier({ chatOutcome: () => chat, connect }).carry(message(), { commit: () => true })).toEqual(chat);
    }
  });

  it('answers later session_ambiguous when another window row has the same Claude conversation', async () => {
    makeWindow({ id: 50, sessionId: 'dup-session' });
    makeWindow({ id: 51, sessionId: 'dup-session' });
    const { socketPath, received } = await listen(120);
    register(120, { sessionId: 'dup-session', messagingSocketPath: socketPath });
    expect(await carrier().carry(message({ toNumber: 50 }))).toEqual({ outcome: 'later', reason: 'session_ambiguous' });
    expect(received).toEqual([]);
  });

  it('answers later session_ambiguous for a CLI chat when another window row has its conversation', async () => {
    const sessions = new SqliteSessionRepository(db);
    const session = sessions.create({
      projectId: 1, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: 'harness-id', cwd: '/tmp',
      configDir: null, model: null, effort: null, permissionMode: 'default',
    });
    makeWindow({ id: 77, sessionId: null });
    db.prepare('UPDATE sessions SET window_id = ?, cli_session_id = ?, cli_config_dir = ?, messaging_enabled = 1 WHERE id = ?')
      .run(77, 'dup-cli', configDir, session.id);
    makeWindow({ id: 78, sessionId: 'dup-cli' });
    const { socketPath, received } = await listen(121);
    register(121, { sessionId: 'dup-cli', messagingSocketPath: socketPath });
    expect(await carrier().carry(message({ toNumber: session.number }))).toEqual({ outcome: 'later', reason: 'session_ambiguous' });
    expect(received).toEqual([]);
  });

  it('also refuses a CLI chat when another window row has the harness session of its window', async () => {
    const sessions = new SqliteSessionRepository(db);
    const session = sessions.create({
      projectId: 1, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: 'harness-dup', cwd: '/tmp',
      configDir: null, model: null, effort: null, permissionMode: 'default',
    });
    makeWindow({ id: 79, sessionId: null });
    db.prepare('UPDATE sessions SET window_id = ?, cli_session_id = ?, cli_config_dir = ?, messaging_enabled = 1 WHERE id = ?')
      .run(79, 'cli-other', configDir, session.id);
    makeWindow({ id: 80, sessionId: 'harness-dup' });
    const { socketPath, received } = await listen(125);
    register(125, { sessionId: 'cli-other', messagingSocketPath: socketPath });
    expect(await carrier().carry(message({ toNumber: session.number }))).toEqual({ outcome: 'later', reason: 'session_ambiguous' });
    expect(received).toEqual([]);
  });

  it('puts a runnable read command into the terminal notice, and names the skill when none is known', async () => {
    makeWindow();
    const { socketPath, received } = await listen(122);
    register(122, { messagingSocketPath: socketPath });
    const m = message();
    const command = `node "/hub/harness/bin/azito-message.mjs" read ${m.id}`;
    expect(await carrier({ readCommand: (id) => `node "/hub/harness/bin/azito-message.mjs" read ${id}` }).carry(m))
      .toEqual({ outcome: 'delivered', terminal: true });
    await waitFor(() => received.length === 1);
    expect(JSON.parse(received[0]).message.content).toBe(terminalNoticeText(999, m.id, command));

    received.length = 0;
    const second = message();
    expect(await carrier({ readCommand: () => null }).carry(second)).toEqual({ outcome: 'delivered', terminal: true });
    await waitFor(() => received.length === 1);
    expect(JSON.parse(received[0]).message.content).toBe(terminalNoticeText(999, second.id));
    expect(JSON.parse(received[0]).message.content).toContain('/azt-message');
    expect(JSON.parse(received[0]).message.content).not.toContain('azito-message.mjs');
  });

  it('warns once per recipient and reason, and again only when the reason changes', async () => {
    makeWindow({ id: 66, sessionId: 'session-window', configDir: path.join(temp, 'missing') });
    const c = carrier();
    expect(await c.carry(message({ toNumber: 66 }))).toEqual({ outcome: 'later', reason: 'claude_not_running' });
    expect(await c.carry(message({ toNumber: 66 }))).toEqual({ outcome: 'later', reason: 'claude_not_running' });
    expect(warnings).toHaveLength(1);
    makeWindow({ id: 67, sessionId: 'session-window' });
    expect(await c.carry(message({ toNumber: 66 }))).toEqual({ outcome: 'later', reason: 'session_ambiguous' });
    expect(await c.carry(message({ toNumber: 66 }))).toEqual({ outcome: 'later', reason: 'session_ambiguous' });
    expect(warnings).toHaveLength(2);
  });
});

describe('TerminalCarrier targets', () => {
  it('answers later no_wake_path for an agent window with no wake path on the hub\'s Linux machine', async () => {
    makeWindow({ id: 60, workerType: 'generic' });
    expect(await carrier().carry(message({ toNumber: 60 }))).toEqual({ outcome: 'later', reason: 'no_wake_path' });
  });

  it('answers later terminal_not_supported for a shell-only window, remote, Windows, macOS and task windows', async () => {
    makeWindow({ id: 69, workerType: null });
    db.prepare("INSERT OR IGNORE INTO servers (name, type) VALUES ('remote', 'agent')").run();
    makeWindow({ id: 61, server: 'remote' });
    makeWindow({ id: 50 });
    expect(await carrier().carry(message({ toNumber: 69 }))).toEqual({ outcome: 'later', reason: 'terminal_not_supported' });
    expect(await carrier().carry(message({ toNumber: 61 }))).toEqual({ outcome: 'later', reason: 'terminal_not_supported' });
    expect(await carrier({ conversations: new Conversations(db, 'win32') }).carry(message({ toNumber: 50 }))).toEqual({ outcome: 'later', reason: 'terminal_not_supported' });
    expect(await carrier({ conversations: new Conversations(db, 'darwin') }).carry(message({ toNumber: 50 }))).toEqual({ outcome: 'later', reason: 'terminal_not_supported' });
  });

  it('settles a message waiting on a claude window into no_wake_path when the window becomes generic', async () => {
    makeWindow({ id: 70, sessionId: null });
    expect(await carrier().carry(message({ toNumber: 70 }))).toEqual({ outcome: 'later', reason: 'claude_not_running' });
    db.prepare("UPDATE windows SET worker_type = 'generic' WHERE id = 70").run();
    expect(await carrier().carry(message({ toNumber: 70 }))).toEqual({ outcome: 'later', reason: 'no_wake_path' });
  });

  it('answers later terminal_not_supported for a task window', async () => {
    makeWindow({ id: 68, ownerType: 'task' });
    expect(await carrier().carry(message({ toNumber: 68 }))).toEqual({ outcome: 'later', reason: 'terminal_not_supported' });
  });

  it('answers failed for a missing conversation, a disabled window, and a disabled sender', async () => {
    makeWindow({ id: 62, enabled: false });
    expect(await carrier().carry(message({ toNumber: 9999 }))).toEqual({ outcome: 'failed', reason: 'conversation_not_found' });
    expect(await carrier().carry(message({ toNumber: 62 }))).toEqual({ outcome: 'failed', reason: 'messaging_off' });
    makeWindow({ id: 63 });
    const sessions = new SqliteSessionRepository(db);
    const sender = sessions.create({
      projectId: 1, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: randomUUID(), cwd: '/tmp',
      configDir: null, model: null, effort: null, permissionMode: 'default',
    });
    expect(await carrier().carry(message({ toNumber: 63, fromNumber: sender.number }))).toEqual({ outcome: 'failed', reason: 'messaging_off' });
  });

  it('sends a Codex window to the codex waker with the terminal notice and never the body', async () => {
    const codexId = '11111111-1111-4111-8111-111111111111';
    makeWindow({ id: 70, workerType: 'codex', sessionId: codexId, configDir: null });
    const requests: Parameters<TerminalWaker['wake']>[0][] = [];
    const waker: TerminalWaker = { wake: async (request) => { requests.push(request); return { outcome: 'delivered', terminal: true }; } };
    const m = message({ toNumber: 70 });
    expect(await carrier({ codexQueue: waker, readCommand: (id) => `node read ${id}` }).carry(m))
      .toEqual({ outcome: 'delivered', terminal: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      conversationId: codexId, configDir: null, message: m,
      text: terminalNoticeText(999, m.id, `node read ${m.id}`),
      window: { id: 70 },
    });
    expect(requests[0].window).not.toBeNull();
    expect(requests[0].text).not.toContain('private body');
    // The Claude socket waker is not asked for a Codex window.
    expect(requests[0].message.noticeId).toBe(m.noticeId);
  });

  it('answers later agent_not_running for a Codex window with no recorded conversation when its late recipient is resolved', async () => {
    makeWindow({ id: 71, workerType: 'codex', sessionId: null });
    const requests: Parameters<TerminalWaker['wake']>[0][] = [];
    const waker: TerminalWaker = {
      wake: async (request) => {
        requests.push(request);
        const resolution = request.window!.resolve(null);
        return resolution.kind === 'refused' ? resolution.outcome : { outcome: 'delivered', terminal: true };
      },
    };
    expect(await carrier({ codexQueue: waker }).carry(message({ toNumber: 71 }))).toEqual({ outcome: 'later', reason: 'agent_not_running' });
    expect(requests).toHaveLength(1);
  });

  it('refuses a disabled Codex window before waking it and resolves an ambiguous Codex conversation late', async () => {
    makeWindow({ id: 72, workerType: 'codex', enabled: false, sessionId: '11111111-1111-4111-8111-111111111111' });
    let called = false;
    const waker: TerminalWaker = { wake: async () => { called = true; return { outcome: 'delivered', terminal: true }; } };
    expect(await carrier({ codexQueue: waker }).carry(message({ toNumber: 72 }))).toEqual({ outcome: 'failed', reason: 'messaging_off' });
    expect(called).toBe(false);
    makeWindow({ id: 73, workerType: 'codex', sessionId: '22222222-2222-4222-8222-222222222222' });
    makeWindow({ id: 74, workerType: 'codex', sessionId: '22222222-2222-4222-8222-222222222222' });
    const requests: Parameters<TerminalWaker['wake']>[0][] = [];
    const lateWaker: TerminalWaker = {
      wake: async (request) => {
        requests.push(request);
        const resolution = request.window!.resolve(null);
        return resolution.kind === 'refused' ? resolution.outcome : { outcome: 'delivered', terminal: true };
      },
    };
    expect(await carrier({ codexQueue: lateWaker }).carry(message({ toNumber: 73 }))).toEqual({ outcome: 'later', reason: 'session_ambiguous' });
    expect(requests).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('answers claude_not_running when the window has no recorded conversation or the sessions folder is missing', async () => {
    makeWindow({ id: 64, sessionId: null });
    expect(await carrier().carry(message({ toNumber: 64 }))).toEqual({ outcome: 'later', reason: 'claude_not_running' });
    makeWindow({ id: 65, configDir: path.join(temp, 'missing') });
    expect(await carrier().carry(message({ toNumber: 65 }))).toEqual({ outcome: 'later', reason: 'claude_not_running' });
  });
});

describeWithSockets('TerminalCarrier write failures', () => {
  it('returns later with the error code when connecting fails, and delivered once writing has started', async () => {
    makeWindow();
    const { socketPath } = await listen(110);
    register(110, { messagingSocketPath: socketPath });
    const uid = process.getuid?.() ?? 0;
    if (uid !== 0) {
      fs.chmodSync(socketPath, 0o000);
      const denied = await carrier().carry(message());
      expect(denied.outcome).toBe('later');
      expect((denied as { reason: string }).reason).toBe('EACCES');
      fs.chmodSync(socketPath, 0o644);
    }
    const fakes = [fakeSocket(), fakeSocket()];
    let next = 0;
    const connect = () => fakes[next++] as unknown as net.Socket;
    const first = carrier({ connect }).carry(message());
    await waitFor(() => fakes[0].listenerCount('error') > 0);
    fakes[0].emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    expect(await first).toEqual({ outcome: 'later', reason: 'ECONNREFUSED' });
    const second = carrier({ connect }).carry(message());
    await waitFor(() => fakes[1].listenerCount('error') > 0);
    fakes[1].emit('connect');
    fakes[1].emit('error', Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    expect(await second).toEqual({ outcome: 'delivered', terminal: true });
  });

  it('times out as later before connect and as delivered after writing started', async () => {
    makeWindow();
    const { socketPath } = await listen(111);
    register(111, { messagingSocketPath: socketPath });
    const fakes = [fakeSocket(), fakeSocket()];
    let next = 0;
    const connect = () => fakes[next++] as unknown as net.Socket;
    const first = carrier({ timeoutMs: 20, connect }).carry(message());
    await waitFor(() => fakes[0].listenerCount('error') > 0);
    expect(await first).toEqual({ outcome: 'later', reason: 'timeout' });
    const second = carrier({ timeoutMs: 20, connect }).carry(message());
    await waitFor(() => fakes[1].listenerCount('error') > 0);
    fakes[1].emit('connect');
    expect(await second).toEqual({ outcome: 'delivered', terminal: true });
  });
});

function fakeSocket(onEnd?: (data: string) => void): EventEmitter & { end: (data: string, cb: () => void) => void; destroy: () => void; ended: string[]; destroyed: boolean } {
  const fake = new EventEmitter() as EventEmitter & { end: (data: string, cb: () => void) => void; destroy: () => void; ended: string[]; destroyed: boolean };
  fake.ended = [];
  fake.destroyed = false;
  fake.end = (data: string) => { fake.ended.push(data); onEnd?.(data); };
  fake.destroy = () => { fake.destroyed = true; };
  return fake;
}
