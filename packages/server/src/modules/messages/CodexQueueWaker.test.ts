import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { CommandSpawnError, CommandTimeoutError, type CommandResult, type CommandSpec } from '../../shared/exec/commandSpec';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { CodexTranscriptSource } from '../transcripts/sources/CodexTranscriptSource';
import { CodexQueueWaker, type CodexQueueWakerDeps } from './CodexQueueWaker';
import { terminalNoticeText, type ConversationMessage } from './ConversationMessage';
import { Conversations } from './Conversations';
import { MessageDispatcher, UNREAD_IN_TERMINAL_MS, type CarryOutcome } from './MessageDispatcher';
import { MessageService } from './MessageService';
import { SqliteMessageRepository } from './SqliteMessageRepository';
import {
  TerminalCarrier, type TerminalWakeRequest, type TerminalWakeWindow, type TerminalWaker, type WindowWakeResolution,
} from './TerminalCarrier';
import { createCodexWindowProbe, type CodexWindowInspector, type CodexWindowInspection, type OpenCodexRollout } from './CodexWindowProbe';
import type { ProcessEntry } from '../../shared/os/processList';
import type { ServerConfig } from '../servers/Server';
import type { Window } from '../windows/Window';
import type { PaneHandle, PaneOrdinal } from '@azito/shared';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';
const THREAD_C = '33333333-3333-4333-8333-333333333333';
const OK: CommandResult = { exitCode: 0, signal: null, stdout: '', stderr: '' };
/** What a codex with the subcommand prints; one without it prints its general help, also with exit code 0. */
const HELP: CommandResult = { ...OK, stdout: 'Usage: codex queue [OPTIONS] --thread <THREAD> --message <TEXT>' };
const GENERAL_HELP: CommandResult = { ...OK, stdout: 'Codex CLI\n\nUsage: codex [OPTIONS] [PROMPT]' };
const CLOSED: CodexWindowInspector = async () => ({ kind: 'not_running' });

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

function rolloutFile(id: string): string {
  const folder = path.join(sessionsDir, '2026', '12', '28');
  fs.mkdirSync(folder, { recursive: true });
  return path.join(folder, `rollout-2026-12-28T00-00-00-${id}.jsonl`);
}

function writeRollout(id: string, options: { subagent?: boolean; exec?: boolean; content?: string } = {}): string {
  const file = rolloutFile(id);
  if (options.content !== undefined) {
    fs.writeFileSync(file, options.content);
    return file;
  }
  const meta = options.subagent
    ? { type: 'session_meta', payload: { id, thread_source: 'subagent', source: { subagent: { thread_spawn: {} } }, parent_thread_id: THREAD_A } }
    : options.exec
      ? { type: 'session_meta', payload: { id, thread_source: 'user', source: 'exec' } }
      : { type: 'session_meta', payload: { id, thread_source: 'user', source: 'cli' } };
  fs.writeFileSync(file, `${JSON.stringify(meta)}\n`);
  return file;
}

function rolloutEntry(id: string, mtimeMs: number, options: { subagent?: boolean; exec?: boolean; content?: string } = {}): OpenCodexRollout {
  const file = writeRollout(id, options);
  fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
  return { sessionId: id, file, mtimeMs };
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
  transcriptSource?: CodexQueueWakerDeps['transcriptSource'];
  inspectWindow?: CodexWindowInspector;
}): { waker: CodexQueueWaker; warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    waker: new CodexQueueWaker({
      codexHome: options.codexHome === undefined ? null : options.codexHome,
      env: options.env ?? { PATH: binDir, HOME: temp },
      transcriptSource: options.transcriptSource ?? new CodexTranscriptSource(sessionsDir),
      inspectWindow: options.inspectWindow ?? CLOSED,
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
  const conversationId = overrides.conversationId ?? THREAD_A;
  const commits: string[] = [];
  const warned: string[] = [];
  const { window: windowOverride, ...rest } = overrides;
  const defaultWindow: TerminalWakeWindow = {
    id: 80,
    resolve: (found): WindowWakeResolution => ({ kind: 'ok', conversationId: found ?? conversationId, configDir: null }),
  };
  return {
    commits,
    warned,
    request: {
      conversationId,
      configDir: null,
      message: m,
      text: terminalNoticeText(999, m.id, `node read ${m.id}`),
      commit: () => { commits.push('commit'); return commitResult; },
      warnNotSent: (reason) => warned.push(reason),
      window: windowOverride === undefined ? defaultWindow : windowOverride,
      ...rest,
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
    expect(calls[0]).toMatchObject({
      file: codex,
      args: ['queue', '--help'],
      timeoutMs: 5000,
      maxOutputBytes: 64 * 1024,
    });
    expect(calls[1]).toMatchObject({
      file: codex,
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
    const invalidRun = recorder();
    let lookups = 0;
    const first = makeWaker({
      run: invalidRun.run,
      transcriptSource: { findSessionFile: (id) => { lookups++; return findSessionFile(id); } },
    });
    expect(await first.waker.wake(invalid.request)).toEqual({ outcome: 'later', reason: 'agent_not_running' });
    expect(lookups).toBe(0);
    expect(invalid.commits).toEqual([]);
    expect(invalidRun.calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);

    const missingRollout = trackingRequest({ conversationId: THREAD_B });
    const second = recorder();
    const secondWaker = makeWaker({ run: second.run });
    expect(await secondWaker.waker.wake(missingRollout.request)).toEqual({ outcome: 'later', reason: 'agent_not_running' });
    expect(missingRollout.commits).toEqual([]);
    expect(second.calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);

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
    let inspected = 0;
    const { calls, run } = recorder({ help: () => (supportsQueue ? HELP : GENERAL_HELP) });
    const { waker } = makeWaker({
      run,
      inspectWindow: async () => { inspected++; return { kind: 'not_running' }; },
    });

    const first = trackingRequest();
    expect(await waker.wake(first.request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
    expect(first.commits).toEqual([]);
    expect(calls).toHaveLength(1);
    const second = trackingRequest();
    expect(await waker.wake(second.request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
    expect(second.commits).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(inspected).toBe(0);

    supportsQueue = true;
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(codex, later, later);
    const third = trackingRequest();
    expect(await waker.wake(third.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(third.commits).toEqual(['commit']);
    expect(inspected).toBe(1);
    expect(calls.map((spec) => spec.args)).toEqual([
      ['queue', '--help'],
      ['queue', '--help'],
      ['queue', '--thread', THREAD_A, '--message', third.request.text],
    ]);
  });

  it.skipIf(process.platform === 'win32')('spawns the PATH name of codex and rechecks when a link is repointed to another codex (real path, same mtime)', async () => {
    const v1 = writeCodex(path.join(temp, 'versions', 'v1', 'codex'));
    const v2 = writeCodex(path.join(temp, 'versions', 'v2', 'codex'));
    const fixed = new Date(1_700_000_000_000);
    fs.utimesSync(v1, fixed, fixed);
    fs.utimesSync(v2, fixed, fixed);
    const link = path.join(binDir, 'codex');
    fs.symlinkSync(v1, link);
    writeRollout(THREAD_A);
    let usesNew = false;
    const { calls, run } = recorder({ help: () => (usesNew ? HELP : GENERAL_HELP) });
    const { waker } = makeWaker({ run });

    expect(await waker.wake(trackingRequest().request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe(link);

    usesNew = true;
    fs.unlinkSync(link);
    fs.symlinkSync(v2, link);
    const delivered = trackingRequest();
    expect(await waker.wake(delivered.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(delivered.commits).toEqual(['commit']);
    expect(calls.map((spec) => spec.file)).toEqual([link, link, link]);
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

  it('answers codex_error and remembers nothing when the help check exits non-zero or is ended by a signal', async () => {
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    let attempt = 0;
    const { calls, run } = recorder({
      help: () => {
        attempt++;
        if (attempt === 1) return { ...GENERAL_HELP, exitCode: 2 };
        if (attempt === 2) return { ...HELP, exitCode: 0, signal: 'SIGTERM' };
        return HELP;
      },
    });
    const { waker } = makeWaker({ run });
    const first = trackingRequest();
    expect(await waker.wake(first.request)).toEqual({ outcome: 'later', reason: 'codex_error' });
    expect(first.commits).toEqual([]);
    const second = trackingRequest();
    expect(await waker.wake(second.request)).toEqual({ outcome: 'later', reason: 'codex_error' });
    expect(second.commits).toEqual([]);
    const third = trackingRequest();
    expect(await waker.wake(third.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(third.commits).toEqual(['commit']);
    expect(calls.map((spec) => spec.args)).toEqual([
      ['queue', '--help'],
      ['queue', '--help'],
      ['queue', '--help'],
      ['queue', '--thread', THREAD_A, '--message', third.request.text],
    ]);
  });

  it('picks the open rollout written last, only after the help check, even when the conversation changes while --help is pending', async () => {
    writeCodex(path.join(binDir, 'codex'));
    const rolloutA = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    let open: OpenCodexRollout[] = [rolloutA];
    let inspected = 0;
    let helpStarted = false;
    let resolveHelp: (result: CommandResult) => void = () => {};
    const helpResult = new Promise<CommandResult>((resolve) => { resolveHelp = resolve; });
    const { calls, run } = recorder({
      help: () => { helpStarted = true; return helpResult; },
    });
    const { waker } = makeWaker({
      run,
      inspectWindow: async () => { inspected++; return { kind: 'running', rollouts: open }; },
    });
    const resolvedWith: Array<string | null> = [];
    const { request, commits } = trackingRequest({
      window: {
        id: 80,
        resolve: (found) => {
          resolvedWith.push(found);
          return { kind: 'ok', conversationId: found ?? THREAD_A, configDir: null };
        },
      },
    });
    const running = waker.wake(request);
    await waitFor(() => helpStarted);
    expect(inspected).toBe(0);
    open = [rolloutA, rolloutB];
    resolveHelp(HELP);
    expect(await running).toEqual({ outcome: 'delivered', terminal: true });
    expect(inspected).toBe(1);
    expect(resolvedWith).toEqual([THREAD_B]);
    expect(commits).toEqual(['commit']);
    const queueCalls = calls.filter((spec) => spec.args.includes('--thread'));
    expect(queueCalls.map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_B, '--message', request.text],
    ]);
  });

  it('leaves out subagent and exec rollouts when picking the open conversation', async () => {
    writeCodex(path.join(binDir, 'codex'));
    const mainRollout = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const subagentRollout = rolloutEntry(THREAD_B, 1_700_000_060_000, { subagent: true });
    const execRollout = rolloutEntry(THREAD_C, 1_700_000_090_000, { exec: true });
    let inspection: CodexWindowInspection = { kind: 'running', rollouts: [mainRollout, subagentRollout, execRollout] };
    const { calls, run } = recorder();
    const { waker } = makeWaker({ run, inspectWindow: async () => inspection });

    const first = trackingRequest();
    expect(await waker.wake(first.request)).toEqual({ outcome: 'delivered', terminal: true });
    expect(calls.filter((spec) => spec.args.includes('--thread')).map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_A, '--message', first.request.text],
    ]);

    inspection = { kind: 'running', rollouts: [subagentRollout, execRollout] };
    const second = trackingRequest();
    expect(await waker.wake(second.request)).toEqual({ outcome: 'later', reason: 'agent_not_running' });
    expect(second.commits).toEqual([]);
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(1);
  });

  it('answers agent_not_verified and commits nothing when any open rollout cannot be classified', async () => {
    writeCodex(path.join(binDir, 'codex'));
    const mainRollout = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const truncated = rolloutEntry(THREAD_B, 1_700_000_060_000, {
      content: '{"type":"session_meta","payload":{"id":"' + THREAD_B,
    });
    const missingFile = rolloutFile(THREAD_C);
    const missing: OpenCodexRollout = { sessionId: THREAD_C, file: missingFile, mtimeMs: 1_700_000_070_000 };
    const deletedFile = rolloutFile(THREAD_C);
    const deleted: OpenCodexRollout = { sessionId: THREAD_C, file: `${deletedFile} (deleted)`, mtimeMs: 1_700_000_080_000 };
    const unknownRollouts = [truncated, missing, deleted];
    for (const unknown of unknownRollouts) {
      const { calls, run } = recorder();
      const { waker } = makeWaker({
        run,
        inspectWindow: async () => ({ kind: 'running', rollouts: [mainRollout, unknown] }),
      });
      const request = trackingRequest();
      expect(await waker.wake(request.request)).toEqual({ outcome: 'later', reason: 'agent_not_verified' });
      expect(request.commits).toEqual([]);
      expect(request.warned).toContain('agent_not_verified');
      expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
    }
  });

  it('rechecks an unavailable queue answer after five minutes but keeps an available one remembered', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_700_000_000_000;
    nowSpy.mockImplementation(() => now);
    try {
      writeCodex(path.join(binDir, 'codex'));
      writeRollout(THREAD_A);
      let supportsQueue = false;
      const { calls, run } = recorder({ help: () => (supportsQueue ? HELP : GENERAL_HELP) });
      const { waker } = makeWaker({ run });

      expect(await waker.wake(trackingRequest().request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
      expect(calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);
      now += 4 * 60 * 1000;
      expect(await waker.wake(trackingRequest().request)).toEqual({ outcome: 'later', reason: 'agent_outdated' });
      expect(calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);

      now += 60 * 1000;
      supportsQueue = true;
      expect(await waker.wake(trackingRequest().request)).toEqual({ outcome: 'delivered', terminal: true });
      expect(calls.map((spec) => spec.args)).toEqual([
        ['queue', '--help'],
        ['queue', '--help'],
        ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
      ]);

      now += 60 * 60 * 1000;
      expect(await waker.wake(trackingRequest().request)).toEqual({ outcome: 'delivered', terminal: true });
      expect(calls.map((spec) => spec.args)).toEqual([
        ['queue', '--help'],
        ['queue', '--help'],
        ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
        ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('leaves the message pending when a running codex has no open rollout or the process cannot be inspected', async () => {
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    let inspection: CodexWindowInspection = { kind: 'running', rollouts: [] };
    const { calls, run } = recorder();
    const { waker } = makeWaker({ run, inspectWindow: async () => inspection });

    const noOpen = trackingRequest();
    expect(await waker.wake(noOpen.request)).toEqual({ outcome: 'later', reason: 'agent_not_running' });
    expect(noOpen.warned).toContain('agent_not_running');
    expect(noOpen.commits).toEqual([]);

    inspection = { kind: 'unverified' };
    const unverified = trackingRequest();
    expect(await waker.wake(unverified.request)).toEqual({ outcome: 'later', reason: 'agent_not_verified' });
    expect(unverified.warned).toContain('agent_not_verified');
    expect(unverified.commits).toEqual([]);
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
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

function processEntry(pid: number, ppid: number, commandLine: string, executable: string | null = null): ProcessEntry {
  return { pid, ppid, startMs: 1000, executable, commandLine, rssBytes: null };
}

function probeFor(processes: ProcessEntry[], openByPid: Map<number, string[]>, targetWindowId = 80): CodexWindowInspector {
  const probeServer = { name: 'local', type: 'local', defaultMux: 'tmux' } as ServerConfig;
  const probeWindow = { id: targetWindowId, serverName: 'local', tmuxTarget: `main:${targetWindowId}` } as Window;
  return createCodexWindowProbe({
    platform: 'linux',
    findWindow: (windowId) => (windowId === targetWindowId ? probeWindow : undefined),
    findServer: () => probeServer,
    mux: {
      resolve: () => ({
        windowExists: async () => true,
        listPanesByRef: async () => [{ ordinal: 1 as PaneOrdinal, handle: 'pane-1' as PaneHandle }],
        panePidByHandle: async () => 100,
      }),
    },
    listProcesses: async () => processes,
    readOpenFiles: async (pid) => ({ kind: 'ok', paths: openByPid.get(pid) ?? [] }),
  });
}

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

  function codexWaker(
    run: (spec: CommandSpec) => Promise<CommandResult>,
    inspectWindow: CodexWindowInspector = CLOSED,
  ): CodexQueueWaker {
    return new CodexQueueWaker({
      codexHome: null,
      env: { PATH: binDir, HOME: temp },
      transcriptSource: new CodexTranscriptSource(sessionsDir),
      inspectWindow,
      run,
      warn: (line) => warnings.push(line),
    });
  }

  it('checks codex queue before choosing the recipient and keeps the message pending until the rollout exists', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'first body' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'pending', reason: 'agent_not_running', notifiedAt: null, notifiedVia: null,
    });
    expect(calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);

    writeRollout(THREAD_A);
    clock += 5000;
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'notified', reason: null, notifiedVia: 'terminal', notifiedAt: expect.any(String),
    });
    expect(calls.filter((spec) => spec.args.includes('--thread')).map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
    ]);
    d.stop();
  });

  it('keeps the message pending as agent_outdated for a codex without the queue subcommand', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder({ help: () => GENERAL_HELP });
    const d = dispatcherFor(codexWaker(run));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'first body' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'pending', reason: 'agent_outdated', notifiedAt: null, notifiedVia: null,
    });
    expect(calls.map((spec) => spec.args)).toEqual([['queue', '--help']]);
    d.stop();
  });

  it('answers later agent_not_running for a closed Codex window with no recorded conversation', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    makeWindow(80, 'codex', null);
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'hello' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'pending', reason: 'agent_not_running', notifiedAt: null, notifiedVia: null,
    });
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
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

  it('delivers to the conversation whose open rollout was written last and records it on the window', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    const rolloutA = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    makeWindow(80, 'codex', THREAD_A);
    let open: OpenCodexRollout[] = [rolloutA];
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run, async () => ({ kind: 'running', rollouts: open })));

    const first = messages.send(sender.id, { to: 'W-80', text: 'one' });
    await d.kick();
    expect(repo.findById(first.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_A);

    // `/new` and a message: a second rollout is open and written, while the recorded session is still the old one.
    open = [rolloutA, rolloutB];
    const second = messages.send(sender.id, { to: 'W-80', text: 'two' });
    await d.kick();
    expect(repo.findById(second.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_B);
    expect(calls.filter((spec) => spec.args.includes('--thread')).map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
      ['queue', '--thread', THREAD_B, '--message', expect.any(String)],
    ]);
    d.stop();
  });

  it('does not send to the old conversation when the open rollout changes while the help check is pending', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    const rolloutA = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    makeWindow(80, 'codex', THREAD_A);
    let open: OpenCodexRollout[] = [rolloutA];
    let helpStarted = false;
    let resolveHelp: (result: CommandResult) => void = () => {};
    const helpResult = new Promise<CommandResult>((resolve) => { resolveHelp = resolve; });
    const { calls, run } = recorder({
      help: () => { helpStarted = true; return helpResult; },
    });
    const d = dispatcherFor(codexWaker(run, async () => ({ kind: 'running', rollouts: open })));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'while waiting' });
    const running = d.kick();
    await waitFor(() => helpStarted);
    open = [rolloutA, rolloutB];
    resolveHelp(HELP);
    await running;
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_B);
    expect(calls.filter((spec) => spec.args.includes('--thread')).map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_B, '--message', expect.any(String)],
    ]);
    d.stop();
  });

  it('re-reads the window setting after the help check and refuses a window disabled meanwhile', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    makeWindow(80, 'codex', THREAD_A);
    let helpStarted = false;
    let resolveHelp: (result: CommandResult) => void = () => {};
    const helpResult = new Promise<CommandResult>((resolve) => { resolveHelp = resolve; });
    const { calls, run } = recorder({
      help: () => { helpStarted = true; return helpResult; },
    });
    const d = dispatcherFor(codexWaker(run));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'disabled later' });
    const running = d.kick();
    await waitFor(() => helpStarted);
    const target = conversations.resolveWindow(80)!;
    conversations.setEnabled(target, false);
    resolveHelp(HELP);
    await running;
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'failed', reason: 'messaging_off', notifiedAt: null, notifiedVia: null,
    });
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
    d.stop();
  });

  it('answers session_ambiguous and leaves the record alone when the open conversation belongs to another window', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    makeWindow(80, 'codex', THREAD_A);
    makeWindow(81, 'codex', THREAD_B);
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run, async () => ({ kind: 'running', rollouts: [rolloutB] })));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'ambiguous' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'pending', reason: 'session_ambiguous', notifiedAt: null, notifiedVia: null,
    });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_A);
    expect(conversations.resolveWindow(81)?.agentSessionId).toBe(THREAD_B);
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
    expect(warnings.some((line) => line.includes('session_ambiguous'))).toBe(true);
    d.stop();
  });

  it('keeps the message pending when a running codex has no open rollout or cannot be inspected', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    makeWindow(80, 'codex', THREAD_A);
    let inspection: CodexWindowInspection = { kind: 'running', rollouts: [] };
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run, async () => inspection));

    const noOpen = messages.send(sender.id, { to: 'W-80', text: 'no rollout open' });
    await d.kick();
    expect(repo.findById(noOpen.id)).toMatchObject({
      state: 'pending', reason: 'agent_not_running', notifiedAt: null, notifiedVia: null,
    });
    inspection = { kind: 'unverified' };
    clock += 5000;
    await d.kick();
    expect(repo.findById(noOpen.id)).toMatchObject({
      state: 'pending', reason: 'agent_not_verified', notifiedAt: null, notifiedVia: null,
    });
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
    d.stop();
  });

  it('delivers to the window codex conversation, not an exec rollout opened by a shell below it, and leaves the recorded ID alone', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    const rolloutA = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder();
    const inspect = probeFor([
      processEntry(100, 1, '-bash'),
      processEntry(120, 100, 'codex', '/usr/local/bin/codex'),
      processEntry(121, 120, '/bin/sh -c "codex exec hello"'),
      processEntry(122, 121, 'codex exec hello', '/usr/local/bin/codex'),
    ], new Map([[120, [rolloutA.file]], [122, [rolloutB.file]]]));
    const d = dispatcherFor(codexWaker(run, inspect));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'to the window' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_A);
    expect(calls.filter((spec) => spec.args.includes('--thread')).map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
    ]);
    d.stop();
  });

  it('ignores a codex app-server child and delivers to the window codex conversation instead', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    const rolloutA = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder();
    const inspect = probeFor([
      processEntry(100, 1, '-bash'),
      processEntry(120, 100, 'codex', '/usr/local/bin/codex'),
      processEntry(121, 120, 'codex app-server --listen stdio://', '/usr/local/bin/codex'),
    ], new Map([[120, [rolloutA.file]], [121, [rolloutB.file]]]));
    const d = dispatcherFor(codexWaker(run, inspect));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'to the window' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_A);
    expect(calls.filter((spec) => spec.args.includes('--thread')).map((spec) => spec.args)).toEqual([
      ['queue', '--thread', THREAD_A, '--message', expect.any(String)],
    ]);
    d.stop();
  });

  it('does not deliver to a codex app-server child when the window codex has no open rollout', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder();
    const inspect = probeFor([
      processEntry(100, 1, '-bash'),
      processEntry(120, 100, 'codex', '/usr/local/bin/codex'),
      processEntry(121, 120, 'codex app-server --listen stdio://', '/usr/local/bin/codex'),
    ], new Map([[121, [rolloutB.file]]]));
    const d = dispatcherFor(codexWaker(run, inspect));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'not now' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'pending', reason: 'agent_not_running', notifiedAt: null, notifiedVia: null,
    });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_A);
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
    d.stop();
  });

  it('does not change the recorded conversation or deliver when an open rollout is unknown', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    const mainRollout = rolloutEntry(THREAD_A, 1_700_000_000_000);
    const truncated = rolloutEntry(THREAD_B, 1_700_000_060_000, {
      content: '{"type":"session_meta","payload":{"id":"' + THREAD_B,
    });
    makeWindow(80, 'codex', THREAD_A);
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run, async () => ({ kind: 'running', rollouts: [mainRollout, truncated] })));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'unknown open file' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({
      state: 'pending', reason: 'agent_not_verified', notifiedAt: null, notifiedVia: null,
    });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_A);
    expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
    expect(warnings.some((line) => line.includes('agent_not_verified'))).toBe(true);
    d.stop();
  });

  it('keeps the message pending and the recorded ID unchanged when the open rollout vanished or is deleted', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    const deletedPath = rolloutFile(THREAD_B);
    let windowId = 80;
    for (const paths of [[rolloutFile(THREAD_B)], [`${deletedPath} (deleted)`]]) {
      makeWindow(windowId, 'codex', THREAD_A);
      const { calls, run } = recorder();
      const inspect = probeFor([
        processEntry(100, 1, '-bash'),
        processEntry(120, 100, 'codex', '/usr/local/bin/codex'),
      ], new Map([[120, paths]]), windowId);
      const d = dispatcherFor(codexWaker(run, inspect));
      const sent = messages.send(sender.id, { to: `W-${windowId}`, text: 'vanished rollout' });
      await d.kick();
      expect(repo.findById(sent.id)).toMatchObject({
        state: 'pending', reason: 'agent_not_verified', notifiedAt: null, notifiedVia: null,
      });
      expect(conversations.resolveWindow(windowId)?.agentSessionId).toBe(THREAD_A);
      expect(calls.filter((spec) => spec.args.includes('--thread'))).toHaveLength(0);
      d.stop();
      windowId++;
    }
  });

  it('aligns the saved pane layout when it records the conversation the window is now running', async () => {
    const sender = makeSender();
    writeCodex(path.join(binDir, 'codex'));
    writeRollout(THREAD_A);
    const rolloutB = rolloutEntry(THREAD_B, 1_700_000_060_000);
    makeWindow(80, 'codex', THREAD_A);
    const savedLayout = {
      layout: '',
      panes: [
        { index: 0, ordinal: 1, command: null, workingDirectory: null, title: null, agentSessionId: THREAD_A, claudeConfigDir: '/old', claudeConfigDirExplicit: true },
        { index: 1, ordinal: 2, command: null, workingDirectory: null, title: null, agentSessionId: 'other', claudeConfigDir: '/other', claudeConfigDirExplicit: true },
      ],
    };
    db.prepare('UPDATE windows SET pane_layout = ? WHERE id = 80').run(JSON.stringify(savedLayout));
    const { calls, run } = recorder();
    const d = dispatcherFor(codexWaker(run, async () => ({ kind: 'running', rollouts: [rolloutB] })));

    const sent = messages.send(sender.id, { to: 'W-80', text: 'after /new' });
    await d.kick();
    expect(repo.findById(sent.id)).toMatchObject({ state: 'notified', notifiedVia: 'terminal' });
    expect(conversations.resolveWindow(80)?.agentSessionId).toBe(THREAD_B);
    const row = db.prepare('SELECT agent_session_id, pane_layout FROM windows WHERE id = 80').get() as { agent_session_id: string; pane_layout: string };
    expect(row.agent_session_id).toBe(THREAD_B);
    const layout = JSON.parse(row.pane_layout) as { panes: Array<{ agentSessionId?: string; claudeConfigDir?: string }> };
    expect(layout.panes[0].agentSessionId).toBe(THREAD_B);
    expect(layout.panes[0].claudeConfigDir).toBeUndefined();
    expect(layout.panes[1].agentSessionId).toBe('other');
    expect(calls.filter((spec) => spec.args.includes('--thread')).map((spec) => spec.args)).toEqual([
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
