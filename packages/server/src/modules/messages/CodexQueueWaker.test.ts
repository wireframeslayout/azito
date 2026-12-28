import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { CommandSpawnError, CommandTimeoutError, type CommandResult, type CommandSpec } from '../../shared/exec/commandSpec';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { CodexTranscriptSource } from '../transcripts/sources/CodexTranscriptSource';
import { CodexQueueWaker } from './CodexQueueWaker';
import { terminalNoticeText, type ConversationMessage } from './ConversationMessage';
import { Conversations } from './Conversations';
import { MessageDispatcher, UNREAD_IN_TERMINAL_MS, type CarryOutcome } from './MessageDispatcher';
import { MessageService } from './MessageService';
import { SqliteMessageRepository } from './SqliteMessageRepository';
import { TerminalCarrier, type TerminalWakeRequest, type TerminalWaker } from './TerminalCarrier';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';
const OK: CommandResult = { exitCode: 0, signal: null, stdout: '', stderr: '' };
/** What a codex with the subcommand prints; one without it prints its general help, also with exit code 0. */
const HELP: CommandResult = { ...OK, stdout: 'Usage: codex queue [OPTIONS] --thread <THREAD> --message <TEXT>' };
const GENERAL_HELP: CommandResult = { ...OK, stdout: 'Codex CLI\n\nUsage: codex [OPTIONS] [PROMPT]' };

let temp: string;
let binDir: string;
let sessionsDir: string;

beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-codex-waker-'));
  binDir = path.join(temp, 'bin');
  sessionsDir = path.join(temp, 'codex-sessions');
  fs.mkdirSync(binDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});

function writeCodex(file: string, mode = 0o755): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, mode);
  return file;
}

function writeRollout(id: string, dir = sessionsDir): string {
  const folder = path.join(dir, '2026', '12', '28');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `rollout-2026-12-28T00-00-00-${id}.jsonl`);
  fs.writeFileSync(file, '{}\n');
  return file;
}

function message(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  const id = randomUUID();
  return {
    id, threadId: id, replyTo: null, fromNumber: 999, toNumber: 80, requestedToNumber: 80, fromName: 'W-999',
    body: 'private body', noticeId: randomUUID(), state: 'pending', reason: null, createdAt: '2026-01-01 00:00:00',
    notifiedAt: null, notifiedVia: null, readAt: null, ...overrides,
  };
}

type SpecHandler = (spec: CommandSpec) => Promise<CommandResult> | CommandResult;

function recorder(handlers: { help?: SpecHandler; queue?: SpecHandler } = {}): { calls: CommandSpec[]; run: (spec: CommandSpec) => Promise<CommandResult> } {
  const calls: CommandSpec[] = [];
  const run = async (spec: CommandSpec): Promise<CommandResult> => {
    calls.push(spec);
    if (spec.args.length === 2 && spec.args[0] === 'queue' && spec.args[1] === '--help') {
      return handlers.help ? handlers.help(spec) : HELP;
    }
    if (spec.args[0] === 'queue') {
      return handlers.queue ? handlers.queue(spec) : OK;
    }
    throw new Error(`unexpected codex arguments: ${spec.args.join(' ')}`);
  };
  return { calls, run };
}

function makeWaker(options: {
  run: (spec: CommandSpec) => Promise<CommandResult>;
  env?: NodeJS.ProcessEnv;
  codexHome?: string | null;
  transcriptSource?: { findSessionFile(sessionId: string): string | null };
}): { waker: CodexQueueWaker; warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    waker: new CodexQueueWaker({
      codexHome: options.codexHome === undefined ? null : options.codexHome,
      env: options.env ?? { PATH: binDir, HOME: temp },
      transcriptSource: options.transcriptSource ?? new CodexTranscriptSource(sessionsDir),
      run: options.run,
      warn: (line) => warnings.push(line),
    }),
  };
}

function trackingRequest(
  overrides: Partial<TerminalWakeRequest> = {},
  commitResult = true,
): { request: TerminalWakeRequest; commits: string[]; warned: string[] } {
  const m = overrides.message ?? message();
  const commits: string[] = [];
  const warned: string[] = [];
  return {
    commits,
    warned,
    request: {
      conversationId: THREAD_A,
      configDir: null,
      message: m,
      text: terminalNoticeText(999, m.id, `node read ${m.id}`),
      commit: () => { commits.push('commit'); return commitResult; },
      warnNotSent: (reason) => warned.push(reason),
      ...overrides,
    },
  };
}

function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) return resolve();
      if (Date.now() > deadline) return reject(new Error('timed out waiting'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

describe('CodexQueueWaker', () => {
  it('queues the terminal notice on the thread with the minimal environment, never the body, after committing', async () => {
    const codex = writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    const env: NodeJS.ProcessEnv = {
      PATH: binDir,
      HOME: temp,
      CODEX_HOME: '/ignored/codex-home',
      OPENAI_API_KEY: 'sk-allowed',
      AZITO_UI_TOKEN: 'ui-secret',
      AZITO_WEBHOOK_TOKEN: 'webhook-secret',
      MISAO_SOCKET: '/tmp/misao.sock',
      CLAUDE_CONFIG_DIR: '/tmp/claude',
    };
    const { calls, run } = recorder();
    const codexHome = path.join(temp, 'codex-home');
    const { waker, warnings } = makeWaker({ run, env, codexHome });
    const { request, commits } = trackingRequest();
    expect(await waker.wake(request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(commits).toEqual(['commit']);
    expect(warnings).toEqual([]);
    expect(calls).toHaveLength(2);
    const realCodex = fs.realpathSync(codex);
    expect(calls[0]).toMatchObject({
      file: realCodex,
      args: ['queue', '--help'],
      timeoutMs: 5000,
      maxOutputBytes: 64 * 1024,
    });
    expect(calls[1]).toMatchObject({
      file: realCodex,
      args: ['queue', '--thread', THREAD_A, '--message', request.text],
      timeoutMs: 15000,
      maxOutputBytes: 64 * 1024,
    });
    const passedEnv = calls[1].env!;
    expect(passedEnv).toEqual({
      PATH: binDir,
      HOME: temp,
      CODEX_HOME: codexHome,
      OPENAI_API_KEY: 'sk-allowed',
    });
    expect(passedEnv).not.toHaveProperty('AZITO_UI_TOKEN');
    expect(passedEnv).not.toHaveProperty('AZITO_WEBHOOK_TOKEN');
    expect(passedEnv).not.toHaveProperty('MISAO_SOCKET');
    expect(passedEnv).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(calls[1].args.join('\n')).not.toContain('private body');
    expect(request.text).toContain('利用者の発言ではありません');
    expect(request.text).toContain(`id: ${request.message.id}`);
  });

  it('leaves the message pending when the id is not a UUID, the rollout is missing or codex is not on PATH', async () => {
    writeCodex(path.join(binDir, 'codex'));
    const findSessionFile = (id: string): string | null => (id === THREAD_A ? '/some/rollout.jsonl' : null);
    const invalid = trackingRequest({ conversationId: 'not-a-uuid' });
    let lookups = 0;
    const first = makeWaker({
      run: recorder().run,
      transcriptSource: { findSessionFile: (id) => { lookups++; return findSessionFile(id); } },
    });
    expect(await first.waker.wake(invalid.request)).toEqual({ outcome: 'later', reason: 'agent_not_running' });
    expect(lookups).toBe(0);
    expect(invalid.commits).toEqual([]);

    const missingRollout = trackingRequest({ conversationId: THREAD_B });
    const second = recorder();
    const secondWaker = makeWaker({ run: second.run });
    expect(await secondWaker.waker.wake(missingRollout.request)).toEqual({ outcome: 'later', reason: 'agent_not_running' });
    expect(missingRollout.commits).toEqual([]);
    expect(second.calls).toEqual([]);

    writeRollout(THREAD_A);
    const emptyBin = path.join(temp, 'empty-bin');
    fs.mkdirSync(emptyBin, { recursive: true });
    const noCodex = recorder();
    const noCodexWaker = makeWaker({ run: noCodex.run, env: { PATH: emptyBin, HOME: temp } });
    const missingBinary = trackingRequest({ conversationId: THREAD_A });
    expect(await noCodexWaker.waker.wake(missingBinary.request)).toEqual({ outcome: 'later', reason: 'ENOENT' });
    expect(missingBinary.commits).toEqual([]);
    expect(noCodex.calls).toEqual([]);

    const noPath = makeWaker({ run: recorder().run, env: { HOME: temp } });
    const missingPath = trackingRequest({ conversationId: THREAD_A });
    expect(await noPath.waker.wake(missingPath.request)).toEqual({ outcome: 'later', reason: 'ENOENT' });
    expect(missingPath.commits).toEqual([]);
  });

  it('answers agent_outdated before commit for a codex without queue and caches that per executable mtime', async () => {
    const codex = writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    let supportsQueue = false;
    const { calls, run } = recorder({ help: () => (supportsQueue ? HELP : GENERAL_HELP) });
    const { waker } = makeWaker({ run });

    const first = trackingRequest();
    expect(await waker.wake(first.request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
    expect(first.commits).toEqual([]);
    expect(calls).toHaveLength(1);
    const second = trackingRequest();
    expect(await waker.wake(second.request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
    expect(second.commits).toEqual([]);
    expect(calls).toHaveLength(1);

    supportsQueue = true;
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(codex, later, later);
    const third = trackingRequest();
    expect(await waker.wake(third.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(third.commits).toEqual(['commit']);
    expect(calls.map((spec) => spec.args)).toEqual([
      ['queue', '--help'],
      ['queue', '--help'],
      ['queue', '--thread', THREAD_A, '--message', third.request.text],
    ]);
  });

  it.skipIf(process.platform === 'win32')('checks again when a link is repointed to another codex (real path, same mtime)', async () => {
    const v1 = writeCodex(path.join(temp, 'versions', 'v1', 'codex'));
    const v2 = writeCodex(path.join(temp, 'versions', 'v2', 'codex'));
    const fixed = new Date(1_700_000_000_000);
    fs.utimesSync(v1, fixed, fixed);
    fs.utimesSync(v2, fixed, fixed);
    const link = path.join(binDir, 'codex');
    fs.symlinkSync(v1, link);
    writeRollout(THREAD_A);
    let usesNew = false;
    const { calls, run } = recorder({ help: () => (usesNew ? HELP : { ...HELP, exitCode: 1 }) });
    const { waker } = makeWaker({ run });

    expect(await waker.wake(trackingRequest().request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe(fs.realpathSync(v1));

    usesNew = true;
    fs.unlinkSync(link);
    fs.symlinkSync(v2, link);
    const delivered = trackingRequest();
    expect(await waker.wake(delivered.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(delivered.commits).toEqual(['commit']);
    expect(calls.map((spec) => spec.file)).toEqual([fs.realpathSync(v1), fs.realpathSync(v2), fs.realpathSync(v2)]);
  });

  it('leaves the message pending and does not cache temporary help-check failures', async () => {
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    let attempt = 0;
    const { calls, run } = recorder({
      help: () => {
        attempt++;
        if (attempt === 1) throw new CommandTimeoutError(5000, '', '');
        if (attempt === 2) throw new CommandSpawnError('EACCES', 'denied');
        return HELP;
      },
    });
    const { waker } = makeWaker({ run });
    const first = trackingRequest();
    expect(await waker.wake(first.request)).toEqual({ outcome: 'later', reason: 'timeout' });
    expect(first.commits).toEqual([]);
    const second = trackingRequest();
    expect(await waker.wake(second.request)).toEqual({ outcome: 'later', reason: 'EACCES' });
    expect(second.commits).toEqual([]);
    const third = trackingRequest();
    expect(await waker.wake(third.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(third.commits).toEqual(['commit']);
    expect(calls).toHaveLength(4);
  });

  it('does not run codex when the ledger commit fails', async () => {
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    const { calls, run } = recorder();
    const { waker } = makeWaker({ run });
    const { request, commits } = trackingRequest({}, false);
    expect(await waker.wake(request)).toEqual({ outcome: 'later', reason: 'ledger_error' });
    expect(commits).toEqual(['commit']);
    expect(calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);
  });

  it('treats every post-commit failure as delivered to the terminal and logs only the message id and exit code or signal', async () => {
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    const firstMessage = message();
    const first = trackingRequest({ message: firstMessage });
    const exitFailure = recorder({ queue: () => ({ exitCode: 7, signal: null, stdout: 'secret stdout', stderr: 'secret stderr' }) });
    const a = makeWaker({ run: exitFailure.run });
    expect(await a.waker.wake(first.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(first.commits).toEqual(['commit']);
    expect(a.warnings).toHaveLength(1);
    expect(a.warnings[0]).toContain(firstMessage.id);
    expect(a.warnings[0]).toContain('exit 7');
    expect(a.warnings[0]).not.toContain('secret');
    expect(a.warnings[0]).not.toContain(first.request.text);
    expect(a.warnings[0]).not.toContain('private body');

    const timeoutMessage = message();
    const timeoutRequest = trackingRequest({ message: timeoutMessage });
    const timeout = makeWaker({ run: recorder({ queue: () => { throw new CommandTimeoutError(15000, 'secret stdout', 'secret stderr'); } }).run });
    expect(await timeout.waker.wake(timeoutRequest.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(timeoutRequest.commits).toEqual(['commit']);
    expect(timeout.warnings).toEqual([`[messages] codex queue for message ${timeoutMessage.id} failed: timeout`]);

    const signalMessage = message();
    const signalRequest = trackingRequest({ message: signalMessage });
    const signal = makeWaker({ run: recorder({ queue: () => ({ exitCode: 137, signal: 'SIGKILL', stdout: '', stderr: '' }) }).run });
    expect(await signal.waker.wake(signalRequest.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(signal.warnings).toEqual([`[messages] codex queue for message ${signalMessage.id} failed: signal SIGKILL`]);
  });

  it('coalesces concurrent help checks for the same executable', async () => {
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    writeRollout(THREAD_B);
    let resolveHelp: (result: CommandResult) => void = () => {};
    const helpResult = new Promise<CommandResult>((resolve) => { resolveHelp = resolve; });
    let helpCalls = 0;
    const { calls, run } = recorder({
      help: () => { helpCalls++; return helpResult; },
    });
    const { waker } = makeWaker({ run });
    const a = trackingRequest({ conversationId: THREAD_A });
    const b = trackingRequest({ conversationId: THREAD_B });
    const first = waker.wake(a.request);
    const second = waker.wake(b.request);
    await waitFor(() => helpCalls === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(helpCalls).toBe(1);
    resolveHelp(HELP);
    expect(await first).toEqual({ outcome: 'delivered', terminal: true });
    expect(await second).toEqual({ outcome: 'delivered', terminal: true });
    expect(helpCalls).toBe(1);
    expect(calls.filter((spec) => spec.args.includes('--help'))).toHaveLength(1);
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(2);
  });
});

describe('CodexQueueWaker with the message ledger', () => {
  let db: SqliteDatabase;
  let repo: SqliteMessageRepository;
  let conversations: Conversations;
  let sessionsRepo: SqliteSessionRepository;
  let messages: MessageService;
  let warnings: string[];
  let clock: number;

  beforeEach(() => {
    db = openDatabase(':memory:');
    db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    repo = new SqliteMessageRepository(db);
    conversations = new Conversations(db, 'linux');
    sessionsRepo = new SqliteSessionRepository(db);
    warnings = [];
    clock = Date.now();
    messages = new MessageService({
      repo, conversations, nudge: () => {}, listSessions: () => [],
    });
  });

  afterEach(() => {
    db.close();
  });

  function makeSender(): { id: number; number: number } {
    const session = sessionsRepo.create({
      projectId: 1, serverName: 'local', taskId: null, harnessSessionId: randomUUID(), cwd: '/tmp',
      configDir: null, model: null, effort: null, permissionMode: 'default',
    });
    db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id = ?').run(session.id);
    return { id: session.id, number: session.number };
  }

  function makeWindow(id: number, workerType: 'codex' | 'claude', agentSessionId: string | null): void {
    db.prepare(`
      INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled, agent_session_id)
      VALUES (?, 'project', 1, 'local', ?, ?, 'agent', ?, 1, ?)
    `).run(id, `m:${id}`, workerType === 'codex' ? 'Codex' : 'Claude', workerType, agentSessionId);
  }

  function dispatcherFor(
    codexQueue: TerminalWaker,
    claudeSocket: TerminalWaker = { wake: async () => ({ outcome: 'later', reason: 'unused' }) },
  ): MessageDispatcher {
    return new MessageDispatcher({
      repo,
      conversations,
      carrier: new TerminalCarrier({
        conversations,
        wakers: { claude_socket: claudeSocket, codex_queue: codexQueue },
        chatOutcome: () => null,
        warn: (line) => warnings.push(line),
      }),
      warn: (line) => warnings.push(line),
      now: () => clock,
    });
  }

  function codexWaker(run: (spec: CommandSpec) => Promise<CommandResult>): CodexQueueWaker {
    return new CodexQueueWaker({
      codexHome: null,
      env: { PATH: binDir, HOME: temp },
      transcriptSource: new CodexTranscriptSource(sessionsDir),
      run,
      warn: (line) => warnings.push(line),
    });
  }

  it('keeps the message pending with a reason and without notified_via when the rollout or codex queue is missing', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder({ help: () => ({ ...OK, exitCode: 2 }) });
    const d = dispatcherFor(codexWaker(run));

    const noRollout = messages.send(sender.id, { to: 'W-80', text: 'first body' });
    await d.kick();
    expect(repo.findById(noRollout.id)).toMatchObject({
      state: 'pending', reason: 'agent_not_running', notifiedAt: null, notifiedVia: null,
    });
    expect(calls).toEqual([]);

    writeRollout(THREAD_A);
    clock += 5000;
    await d.kick();
    expect(repo.findById(noRollout.id)).toMatchObject({
      state: 'pending', reason: 'agent_outdated', notifiedAt: null, notifiedVia: null,
    });
    expect(calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);
    d.stop();
  });

  it('records a post-commit failure as notified via terminal, never resends it, and marks it unread_in_terminal after 60 s', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder({ queue: () => ({ exitCode: 1, signal: null, stdout: 'secret', stderr: 'secret stderr' }) });
    const d = dispatcherFor(codexWaker(run));
    const sent = messages.send(sender.id, { to: 'W-80', text: 'private body' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'notified', reason: null, notifiedVia: 'terminal', notifiedAt: expect.any(String),
    });
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(1);
    expect(warnings.some((line) => line.includes(sent.id) && line.includes('exit 1'))).toBe(true);
    expect(warnings.join('\n')).not.toContain('secret');
    expect(warnings.join('\n')).not.toContain('private body');

    clock += UNREAD_IN_TERMINAL_MS + 5000;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'notified', notifiedVia: 'terminal', reason: 'unread_in_terminal',
    });
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(1);
    d.stop();
  });

  it('reads the window\'s current agent_session_id on every delivery, not the one from an earlier message', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run));
    const first = messages.send(sender.id, { to: 'W-80', text: 'one' });
    await d.kick();
    expect(repo.findById(first.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });

    writeRollout(THREAD_B);
    db.prepare('UPDATE windows SET agent_session_id = ? WHERE id = 80').run(THREAD_B);
    const second = messages.send(sender.id, { to: 'W-80', text: 'two' });
    await d.kick();
    expect(repo.findById(second.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    const queueCalls = calls.filter((spec) => spec.args.includes('--thread'));
    expect(queueCalls.map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
      ['queue', '--thread', THREAD_B, '--message', expect.any(String)],
    ]);
    d.stop();
  });

  it('delivers messages to one Codex window one at a time, in order', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    makeWindow(80, 'codex', THREAD_A);
    const releases: Array<(result: CommandResult) => void> = [];
    const started: string[] = [];
    const { run } = recorder({
      queue: (spec) => new Promise<CommandResult>((resolve) => {
        started.push(spec.args[spec.args.length - 1]);
        releases.push(resolve);
      }),
    });
    const d = dispatcherFor(codexWaker(run));
    const first = messages.send(sender.id, { to: 'W-80', text: 'first' });
    const second = messages.send(sender.id, { to: 'W-80', text: 'second' });
    const running = d.kick();
    await waitFor(() => started.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toHaveLength(1);
    releases.shift()!(OK);
    await waitFor(() => started.length === 2);
    releases.shift()!(OK);
    await running;
    expect(repo.findById(first.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(repo.findById(second.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(started[0]).toContain(first.id);
    expect(started[1]).toContain(second.id);
    d.stop();
  });

  it('does not hold another recipient while a codex queue --help check drags on', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    makeWindow(81, 'codex', THREAD_A);
    makeWindow(82, 'claude', 'claude-session-82');
    let resolveHelp: (result: CommandResult) => void = () => {};
    const helpResult = new Promise<CommandResult>((resolve) => { resolveHelp = resolve; });
    let helpStarted = false;
    const { run } = recorder({
      help: () => { helpStarted = true; return helpResult; },
    });
    const claudeWaker: TerminalWaker = {
      wake: async (request) => {
        expect(request.conversationId).toBe('claude-session-82');
        if (!request.commit()) return { outcome: 'later', reason: 'ledger_error' } satisfies CarryOutcome;
        return { outcome: 'delivered', terminal: true } satisfies CarryOutcome;
      },
    };
    const d = dispatcherFor(codexWaker(run), claudeWaker);
    const codexMessage = messages.send(sender.id, { to: 'W-81', text: 'for codex' });
    const claudeMessage = messages.send(sender.id, { to: 'W-82', text: 'for claude' });
    const running = d.kick();
    await waitFor(() => helpStarted);
    await waitFor(() => repo.findById(claudeMessage.id)?.state === 'notified');
    expect(repo.findById(claudeMessage.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(repo.findById(codexMessage.id)).toMatchObject({ state: 'pending' });
    resolveHelp(HELP);
    await running;
    expect(repo.findById(codexMessage.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    d.stop();
  });
});
