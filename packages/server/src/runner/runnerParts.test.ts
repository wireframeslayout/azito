import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planSpawn } from './claudeCommand';
import { ClaudeProcess } from './ClaudeProcess';
import { CommandLedger } from './CommandLedger';
import { Conversation, type ScheduleKeeping } from './Conversation';
import { runSession } from './runSession';
import { RUNNER_PROTOCOL } from '../shared/sessionRunner/protocol';
import { OutputLog } from './OutputLog';
import { ScheduleTracker } from '../shared/sessionRunner/scheduleTracker';
import { claudeDriverOf } from './harness/claudeDriver';
import { HARNESS_DRIVERS } from './harness/harnessDrivers';
import { claudeReader } from '../shared/sessionRunner/harness/claudeEvents';
import { shortened } from './outputRecords';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-runner-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const keeping = (tracker: ScheduleTracker): ScheduleKeeping => ({ tracker, save: () => {} });
const noSchedules = (): ScheduleKeeping => keeping(new ScheduleTracker({ conversationId: 'c', schedules: [], unknown: false, unconfirmed: [] }));

describe('CommandLedger', () => {
  it('reads back what was recorded, past a line cut short by a crash', () => {
    const file = path.join(dir, 'commands.log');
    const ledger = new CommandLedger(file);
    ledger.record('a', 'accepted');
    ledger.record('a', 'delivered');
    fs.appendFileSync(file, '{"id":"b","phase":"acc');
    ledger.record('c', 'accepted');
    const again = new CommandLedger(file);
    expect([again.phase('a'), again.phase('b'), again.phase('c')]).toEqual(['delivered', 'none', 'accepted']);
  });
});

describe('OutputLog', () => {
  it('numbers on across restarts and, over its limit, drops what was confirmed and then all but what turns need', () => {
    const file = path.join(dir, 'output.jsonl');
    const log = new OutputLog(file, 600, claudeReader);
    for (let i = 0; i < 4; i++) log.append('claude', { type: 'assistant', text: 'x'.repeat(100) });
    log.ack(4);
    for (let i = 0; i < 3; i++) log.append('claude', { type: 'assistant', text: 'y'.repeat(100) });
    expect(log.after(0).every((r) => r.seq >= 4)).toBe(true);
    for (let i = 0; i < 8; i++) log.append('claude', { type: 'assistant', text: 'z'.repeat(100) });
    log.append('claude', { type: 'result' });
    expect(log.after(0).map((r) => r.data.type)).toContain('output_limit');
    expect(log.after(0).at(-1)!.data.type).toBe('result');
    expect(new OutputLog(file, 600, claudeReader).seq).toBe(log.seq);
  });

  it('never restarts its numbers, even when everything was confirmed and dropped', () => {
    const file = path.join(dir, 'output.jsonl');
    const log = new OutputLog(file, 100, claudeReader);
    for (let i = 0; i < 3; i++) log.append('claude', { type: 'result', text: 'x'.repeat(100) });
    log.ack(3);
    log.append('claude', { type: 'result' });
    log.ack(4);
    log.append('claude', { type: 'result', text: 'x'.repeat(200) });
    log.ack(5);
    const compacted = new OutputLog(file, 100, claudeReader);
    compacted.ack(compacted.seq);
    compacted.append('claude', { type: 'result' });
    expect(compacted.seq).toBeGreaterThan(5);
    expect(new OutputLog(file, 100, claudeReader).seq).toBe(compacted.seq);
  });

  it('keeps the kind and IDs of a line too large to keep', () => {
    const log = new OutputLog(path.join(dir, 'output.jsonl'), 10 * 1024 * 1024, claudeReader);
    log.append('claude', { type: 'control_request', request_id: 'r', request: { input: 'x'.repeat(2 * 1024 * 1024) } });
    expect(log.after(0)[0].data).toMatchObject({ type: 'control_request', request_id: 'r', truncated: true });
  });
});

describe('a claude that is not there', () => {
  const failureOf = (env: Record<string, string>, cwd: string) => new Promise<string>((resolve) => {
    new ClaudeProcess(['azito-no-such-claude'], [], cwd, env, { onLine: () => {}, onExit: (exit) => resolve(exit.stderrTail) });
  });

  // On Windows the program is looked for before anything is started (the last case here).
  it.skipIf(process.platform === 'win32')('is said with the PATH it was looked for in, only its beginning when long', async () => {
    await expect(failureOf({ PATH: '/opt/a:/opt/b' }, dir)).resolves.toContain('not found on PATH (searched: /opt/a:/opt/b)');
    const long = await failureOf({ PATH: `/first:${'/very/long'.repeat(300)}` }, dir);
    expect(long).toContain('searched: /first:');
    expect(long.length).toBeLessThan(1100);
  });

  it.skipIf(process.platform === 'win32')('is not said of a folder that is gone', async () => {
    await expect(failureOf({ PATH: '/opt/a' }, path.join(dir, 'gone'))).resolves.not.toContain('not found on PATH');
  });

  it('is said with the PATH on Windows too', () => {
    expect(() => planSpawn('win32', ['claude'], [], { Path: 'C:\\npm;C:\\tools' }, () => false))
      .toThrow('claude was not found on PATH (searched: C:\\npm;C:\\tools)');
  });
});

// A runner that has begun to end (idle, or told to) while claude is still a process: nothing of a message can be written then.
describe('a message that comes while claude is being ended', () => {
  it('is refused as not taken, so that the hub gives it to a new runner', async () => {
    // Stays for a while after its input is closed, as claude does while it ends.
    const lingering = "process.stdin.resume(); process.stdin.on('end', () => setTimeout(() => process.exit(0), 500));";
    let exited = (): void => {};
    const gone = new Promise<void>((resolve) => { exited = resolve; });
    const claude = new ClaudeProcess([process.execPath, '-e', lingering], [], dir, { PATH: process.env.PATH ?? '' }, { onLine: () => {}, onExit: () => exited() });
    const conversation = new Conversation(new CommandLedger(path.join(dir, 'ledger')), new OutputLog(path.join(dir, 'output'), 1 << 20, claudeReader), claudeReader, noSchedules());
    conversation.attach(claudeDriverOf(claude));
    claude.end();
    await expect(conversation.take({ id: 'm1', kind: 'user', text: 'hi' })).resolves.toEqual({ outcome: 'rejected', reason: 'claude has ended' });
    await gone;
  });
});

// The spec holds the environment of claude.
describe('a runner that cannot read what it needs', () => {
  it.each([['another protocol', '{"protocol":0}'], ['no key beside it', JSON.stringify({ protocol: RUNNER_PROTOCOL })]])('removes its spec (%s)', async (_name, content) => {
    const spec = path.join(dir, 'spec-1.json');
    fs.writeFileSync(spec, content);
    await expect(runSession(spec, HARNESS_DRIVERS)).rejects.toThrow();
    expect(fs.existsSync(spec)).toBe(false);
  });
});

describe('planSpawn', () => {
  const env = { Path: 'C:\\npm', PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };

  it('starts a POSIX program as it is', () => {
    expect(planSpawn('linux', ['claude'], ['-p'], {})).toEqual({ file: 'claude', args: ['-p'], windowsVerbatimArguments: false });
  });

  it('finds claude.cmd on Windows and runs it through cmd.exe', () => {
    const plan = planSpawn('win32', ['claude'], ['-p'], env, (file) => file === 'C:\\npm\\claude.CMD');
    expect(plan).toEqual({ file: env.ComSpec, args: ['/d', '/s', '/c', '""C:\\npm\\claude.CMD" -p"'], windowsVerbatimArguments: true });
  });

  it('quotes a path with spaces for cmd.exe', () => {
    const plan = planSpawn('win32', ['C:\\npm\\claude.cmd'], ['--mcp-config', 'C:\\Users\\A B\\mcp.json'], env);
    expect(plan.args.at(-1)).toBe('""C:\\npm\\claude.cmd" --mcp-config "C:\\Users\\A B\\mcp.json""');
    expect(() => planSpawn('win32', ['C:\\npm\\claude.cmd'], ['C:\\A B\\'], env)).toThrow(/cmd\.exe/);
  });

  it('refuses a word cmd.exe would read as its own', () => {
    expect(() => planSpawn('win32', ['claude'], ['a&b'], env, () => true)).not.toThrow();
    expect(() => planSpawn('win32', ['C:\\x\\claude.cmd'], ['a&b'], env)).toThrow(/cmd\.exe/);
  });
});

describe('OutputLog at its limit', () => {
  const big = 'x'.repeat(300);

  it('gives no number to what it does not keep, so a later runner never goes back', () => {
    const file = path.join(dir, 'output.jsonl');
    const log = new OutputLog(file, 500, claudeReader);
    let highest = 0;
    for (let i = 0; i < 12; i++) highest = Math.max(highest, log.append('claude', { type: 'assistant', text: big })?.seq ?? 0);
    // The one record that says the limit was reached is numbered too, so it may be one ahead; never behind.
    expect(new OutputLog(file, 500, claudeReader).seq).toBeGreaterThanOrEqual(highest);
  });

  it('keeps what turns are recorded from when it shortens a long line', () => {
    const log = new OutputLog(path.join(dir, 'output.jsonl'), 10 * 1024 * 1024, claudeReader);
    log.append('claude', { type: 'result', user_message_uuids: ['a', 'b'], is_error: true, terminal_reason: 'aborted_tools', usage: { input_tokens: 1 }, result: 'x'.repeat(2 * 1024 * 1024) });
    expect(log.after(0)[0].data).toMatchObject({ user_message_uuids: ['a', 'b'], is_error: true, terminal_reason: 'aborted_tools', usage: { input_tokens: 1 } });
  });

  it('does not rewrite the file for every record once nothing more can be dropped', () => {
    const log = new OutputLog(path.join(dir, 'output.jsonl'), 500, claudeReader);
    const rename = vi.spyOn(fs, 'renameSync');
    for (let i = 0; i < 40; i++) log.append('claude', { type: 'assistant', text: big });
    expect(rename.mock.calls.length).toBeLessThanOrEqual(2);
    rename.mockRestore();
  });

  it('keeps the title of a title answer when it shortens a long line', () => {
    const log = new OutputLog(path.join(dir, 'output.jsonl'), 10 * 1024 * 1024, claudeReader);
    log.append('claude', {
      type: 'control_response',
      response: { subtype: 'success', request_id: 'title:abc', response: { title: '表の並び順が保存されない' } },
      padding: 'x'.repeat(2 * 1024 * 1024),
    });
    log.append('claude', {
      type: 'control_response',
      response: { subtype: 'success', request_id: 'title:def', response: { title: null } },
      padding: 'x'.repeat(2 * 1024 * 1024),
    });
    expect(log.after(0)[0].data).toMatchObject({
      type: 'control_response', truncated: true,
      response: { subtype: 'success', request_id: 'title:abc', response: { title: '表の並び順が保存されない' } },
    });
    expect(log.after(0)[1].data).toMatchObject({
      type: 'control_response', truncated: true,
      response: { subtype: 'success', request_id: 'title:def', response: { title: null } },
    });
  });
});

describe('a title that is far too long', () => {
  it('is cut to its beginning in a shortened line', () => {
    const kept = claudeReader.shortened({ type: 'control_response', response: { subtype: 'success', request_id: 'title:abc', response: { title: `始まり${'x'.repeat(1 << 20)}` } } });
    const { title } = (kept.response as { response: { title: string } }).response;
    expect(title).toHaveLength(2000);
    expect(title.startsWith('始まり')).toBe(true);
  });
});

describe('a title request', () => {
  it('asks claude to name the conversation without making it work, and cuts a long description to 2000 characters', () => {
    const written: Record<string, unknown>[] = [];
    const claude = { takesInput: true, write: async (line: Record<string, unknown>) => { written.push(line); } } as unknown as ClaudeProcess;
    const conversation = new Conversation(new CommandLedger(path.join(dir, 'ledger')), new OutputLog(path.join(dir, 'output'), 1 << 20, claudeReader), claudeReader, noSchedules());
    conversation.attach(claudeDriverOf(claude));
    conversation.lastActivity = 123;
    conversation.title('abc', 'あ'.repeat(2100));
    expect(conversation.working).toBe(false);
    expect(conversation.busy).toBe(false);
    expect(conversation.lastActivity).toBe(123);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      type: 'control_request',
      request_id: 'title:abc',
      request: { subtype: 'generate_session_title', persist: false },
    });
    expect([...((written[0].request as { description: string }).description)]).toHaveLength(2000);
  });

  it('does not take the answer for activity, so that an idle runner still ends in time', () => {
    const conversation = new Conversation(new CommandLedger(path.join(dir, 'ledger')), new OutputLog(path.join(dir, 'output'), 1 << 20, claudeReader), claudeReader, noSchedules());
    conversation.lastActivity = 123;
    for (const answer of [
      { subtype: 'success', request_id: 'title:abc', response: { title: '題名' } },
      { subtype: 'success', request_id: 'title:abc', response: { title: null } },
      { subtype: 'error', request_id: 'title:abc', error: 'no' },
    ]) conversation.onLine({ type: 'control_response', response: answer });
    expect(conversation.lastActivity).toBe(123);
    conversation.onLine({ type: 'control_response', response: { subtype: 'success', request_id: 'other' } });
    expect(conversation.lastActivity).not.toBe(123);
  });

  it('writes nothing once claude takes no input', () => {
    const write = vi.fn(async () => undefined);
    const conversation = new Conversation(new CommandLedger(path.join(dir, 'ledger')), new OutputLog(path.join(dir, 'output'), 1 << 20, claudeReader), claudeReader, noSchedules());
    conversation.attach(claudeDriverOf({ takesInput: false, write } as unknown as ClaudeProcess));
    conversation.title('abc', 'hi');
    expect(write).not.toHaveBeenCalled();
  });
});

describe('what a conversation counts as going on', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-conversation-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const conversationWith = (tracker: ScheduleTracker) => new Conversation(new CommandLedger(path.join(dir, 'ledger')), new OutputLog(path.join(dir, 'output'), 1 << 20, claudeReader), claudeReader, keeping(tracker));

  it('keeps it for what a CLI may have deleted only as long as for an unknown list', () => {
    const job = { id: 'a', description: '', humanSchedule: '', recurring: true, nextFireAt: null, expiresAt: Date.now() + 1e9, survivesRestart: true };
    const conversation = conversationWith(new ScheduleTracker({ conversationId: 'c', schedules: [job], unknown: true, unconfirmed: ['a'] }));
    expect(conversation.hasWork(conversation.lastActivity + 999, 1000)).toBe(true);
    // Not at the very end: adding to a fraction of a millisecond and taking it off again may round just short.
    expect(conversation.hasWork(conversation.lastActivity + 1001, 1000)).toBe(false);
    expect(conversation.work.schedules).toHaveLength(1);
  });

  it.each(['completed', 'cancelled'])('ends the turn of a schedule when it is %s without a result', (state) => {
    const conversation = conversationWith(noSchedules().tracker);
    conversation.onLine({ type: 'command_lifecycle', command_uuid: 'x', state: 'started', wakeup_source: 'schedule_wakeup' });
    expect(conversation.working).toBe(true);
    conversation.onLine({ type: 'command_lifecycle', command_uuid: 'x', state });
    expect(conversation.working).toBe(false);
  });
});

describe('what is kept of a record too large to keep whole', () => {
  it('keeps of a line of claude also the fields the runner\'s own records use', () => {
    const line = { type: 'control_cancel_request', request_id: 'r', reason: 'x', code: 1, message: 'left out' };
    expect(shortened(claudeReader, 'claude', line)).toEqual({ truncated: true, type: 'control_cancel_request', request_id: 'r', reason: 'x', code: 1 });
  });

  it('keeps how claude ended whatever the harness reads, with the end of what it said', () => {
    const ended = { type: 'claude_exit', code: 1, signal: null, stderrTail: `${'x'.repeat(3000)}end`, background: ['t'], selfTurn: true, instance: 2 };
    expect(shortened(claudeReader, 'runner', ended)).toEqual({ truncated: true, ...ended, stderrTail: ended.stderrTail.slice(-2000) });
  });
});

// The one-shot Windows task is named per start: a runner that starts nothing removes its own.
describe.skipIf(process.platform === 'win32')('a runner that starts nothing', () => {
  async function taskDeletionOf(harness: string, latest: number): Promise<string> {
    const runnerDir = path.join(dir, '1');
    fs.mkdirSync(runnerDir);
    const deleted = path.join(dir, 'deleted');
    const schtasks = path.join(dir, 'schtasks');
    fs.writeFileSync(schtasks, `#!/bin/sh\necho "$@" > '${deleted}.tmp' && mv '${deleted}.tmp' '${deleted}'\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(runnerDir, 'key'), 'k');
    fs.writeFileSync(path.join(runnerDir, 'instance'), String(latest));
    const spec = path.join(runnerDir, 'spec-1.json');
    fs.writeFileSync(spec, JSON.stringify({ protocol: RUNNER_PROTOCOL, instance: 1, harness, windowsTask: { schtasks, name: 'the-task' } }));
    await runSession(spec, HARNESS_DRIVERS).catch(() => undefined);
    await vi.waitFor(() => expect(fs.existsSync(deleted)).toBe(true));
    return fs.readFileSync(deleted, 'utf8').trim();
  }

  it.each([['a harness it does not have', 'nope', 1], ['a later start having replaced it', 'claude', 2]])(
    'removes the task that started it: %s',
    async (_name, harness, latest) => {
      await expect(taskDeletionOf(harness, latest)).resolves.toBe('/Delete /TN the-task /F');
    },
  );
});
