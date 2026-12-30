// Which processes count as a conversation's claude, and which of them may be ended.
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessEntry } from '../../../shared/os/processList';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { RUNNER_FILES } from '../../../shared/sessionRunner/sessionFiles';
import { holdConversationLock } from '../../../runner/conversationLock';
import { processesOf } from '../harness/conversationHarnesses';
import { RunnerDirectory } from './RunnerDirectory';
import { claudeProcesses } from './harness/claudeHostHarness';
import { processInspector, type ProcessInfo } from './processInspect';

const ID = '11111111-2222-4333-8444-555555555555';
const START = Date.now() - 60_000;

let root: string;
let processes: ProcessEntry[];
let infos: Map<number, ProcessInfo>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-directory-'));
  processes = [];
  infos = new Map();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function add(pid: number, commandLine: string, info: Partial<ProcessInfo> = {}, ppid = 1, startMs = START): void {
  processes.push({ pid, ppid, startMs, executable: null, commandLine, rssBytes: null });
  infos.set(pid, { owner: 'mine', name: 'claude.exe', ...info });
}

const directory = (platform: NodeJS.Platform = 'linux') => new RunnerDirectory({
  root,
  dbGeneration: 2,
  platform,
  uid: 1000,
  listProcesses: async () => processes,
  inspect: async (pids) => new Map(pids.map((pid) => [pid, infos.get(pid)!])),
  conversationIds: () => [ID],
  harnessesOf: () => [claudeProcesses],
});

function file(name: string, content: string): void {
  const full = path.join(root, 'g2-1', name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

describe('a claude that has the conversation open', () => {
  it.each([
    ['linux', `claude --resume ${ID}`],
    ['linux', `node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js -p --session-id=${ID}`],
    ['win32', `claude.exe --resume\t${ID}`],
    ['win32', `"C:\\Program Files\\claude\\claude.exe" "--resume" "${ID}"`],
  ])('counts, whatever separates its arguments (%s %s)', async (platform, commandLine) => {
    add(50, commandLine);
    await expect(directory(platform as NodeJS.Platform).whatRuns(1)).resolves.toMatchObject({ reason: expect.stringContaining('50'), confirmable: false });
  });

  it.each([
    ['another program with the same arguments', `other-tool --resume ${ID}`, {}],
    ['another user', `claude --resume ${ID}`, { owner: 'other' as const }],
    ['the ID only inside another word', `claude --note x--resume ${ID}0`, {}],
  ])('does not count %s', async (_name, commandLine, info) => {
    add(50, commandLine, info);
    await expect(directory().whatRuns(1)).resolves.toBeNull();
  });

  it('is never ended when AZITO did not start it', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    add(50, `claude -p --input-format stream-json --permission-prompt-tool stdio --resume ${ID}`);
    await expect(directory().endOrphans(1)).resolves.toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it('is found behind the options of node', async () => {
    add(50, `node.exe --max-old-space-size=4096 --require x.js C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js --resume ${ID}`);
    await expect(directory('win32').whatRuns(1)).resolves.toMatchObject({ reason: expect.stringContaining('50'), confirmable: false });
  });
});

describe('a process whose command line cannot be read', () => {
  beforeEach(() => {
    add(50, '', { name: 'node.exe', owner: 'unknown' });
    add(51, '', { name: 'svchost.exe' });
    add(52, '', { name: 'claude.exe', owner: 'other' });
  });
  const launch = (record: object) => file('1/runner-1.json', JSON.stringify(record));

  it('does not stop a start when every launch of the conversation has a recorded result', async () => {
    launch({ pid: 10, startMs: START, claudePid: null, claudeStartMs: null });
    await expect(directory('win32').whatRuns(1)).resolves.toBeNull();
  });

  it('does while a launch has none, names it, and can be confirmed away by the user', async () => {
    launch({ pid: null, startMs: null, claudePid: null, claudeStartMs: null, pending: true });
    await expect(directory('win32').whatRuns(1)).resolves.toMatchObject({ reason: expect.stringMatching(/cannot read.*50/), confirmable: true });
    await expect(directory('win32').confirmStopped(1, [{ generation: 1, instance: 1 }])).resolves.toBe(true);
    await expect(directory('win32').whatRuns(1)).resolves.toBeNull();
  });

  it('confirms only the launches that are named, and leaves what the runner wrote as it is', async () => {
    const pending = { pid: null, startMs: null, claudePid: null, claudeStartMs: null, pending: true };
    launch(pending);
    file('1/runner-2.json', JSON.stringify(pending));
    await expect(directory('win32').whatRuns(1)).resolves.toMatchObject({ launches: [{ generation: 1, instance: 1 }, { generation: 1, instance: 2 }] });
    await expect(directory('win32').confirmStopped(1, [{ generation: 1, instance: 1 }])).resolves.toBe(true);
    await expect(directory('win32').whatRuns(1)).resolves.toMatchObject({ confirmable: true, launches: [{ generation: 1, instance: 2 }] });
    await expect(directory('win32').confirmStopped(1, [{ generation: 1, instance: 1 }])).resolves.toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'g2-1', '1', 'runner-1.json'), 'utf8'))).toEqual(pending);
  });

  it.each([
    ['a runner is starting', () => file('1/spec-1.json', '{}')],
    ['a recorded process is alive', () => { file('1/runner-2.json', JSON.stringify({ pid: 10, startMs: START, claudePid: 20, claudeStartMs: START })); add(20, 'claude', {}); }],
    ['another claude has it open', () => add(60, `claude --resume ${ID}`)],
  ])('takes no confirmation while %s', async (_name, arrange) => {
    launch({ pid: null, startMs: null, claudePid: null, claudeStartMs: null, pending: true });
    if (_name === 'another claude has it open') processes = [];
    arrange();
    await expect(directory('win32').confirmStopped(1, [{ generation: 1, instance: 1 }])).resolves.toBe(false);
  });
});

describe('a conversation of an unknown harness', () => {
  const unknown = () => new RunnerDirectory({
    root, dbGeneration: 2, platform: 'linux', uid: 1000, conversationIds: () => [ID], harnessesOf: () => processesOf('other'),
    listProcesses: async () => processes,
    inspect: async (pids) => new Map(pids.map((pid) => [pid, infos.get(pid)!])),
  });

  it('is open where any program names it', async () => {
    add(60, `other-program --resume=${ID}`, { name: 'other-program' });
    await expect(unknown().whatRuns(1)).resolves.toMatchObject({ confirmable: false, reason: expect.stringContaining('pid 60') });
  });

  it('cannot be told about any unreadable program while a start is unaccounted for', async () => {
    file('1/runner-1.json', JSON.stringify({ pid: null, startMs: null, claudePid: null, claudeStartMs: null, pending: true }));
    add(61, '', { name: 'other-program', owner: 'unknown' });
    await expect(unknown().whatRuns(1)).resolves.toMatchObject({ confirmable: true });
  });
});

describe('what cannot be checked', () => {
  it('rejects, and is never "nothing is there"', async () => {
    file('1/runner-1.json', JSON.stringify({ pid: 10, startMs: START, claudePid: 20, claudeStartMs: START }));
    const unreachable = new RunnerDirectory({
      root, dbGeneration: 2, platform: 'linux', uid: 1000, conversationIds: () => [ID], harnessesOf: () => [claudeProcesses],
      listProcesses: async () => { throw new Error('unreachable'); },
      inspect: async () => new Map(),
    });
    for (const asked of [unreachable.whatRuns(1), unreachable.isRunning(1), unreachable.endOrphans(1), unreachable.confirmStopped(1, [])]) {
      await expect(asked).rejects.toThrow('unreachable');
    }
  });

  it('includes a process look-up on macOS that fails', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: 'ps: timed out', exitCode: 2, signal: null }));
    await expect(processInspector('darwin', 501, run)([20])).rejects.toThrow(/exit 2/);
    run.mockResolvedValue({ stdout: '', stderr: '', exitCode: 1, signal: null });
    await expect(processInspector('darwin', 501, run)([20])).resolves.toEqual(new Map());
  });
});

describe('what a runner recorded', () => {
  const record = (more: object = {}) => file('1/runner-1.json', JSON.stringify({ pid: 10, startMs: START, claudePid: 20, claudeStartMs: START, ...more }));
  const ended = () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    return { kill, pids: () => [...new Set(kill.mock.calls.map(([pid]) => Math.abs(pid as number)))].sort((a, b) => a - b) };
  };

  it('is ended with what lives below it, and nothing that started before its parent', async () => {
    record({ descendants: [{ pid: 30, startMs: START + 1000 }] });
    add(30, 'node server.js', {}, 20, START + 1000);
    add(31, 'worker', {}, 30, START + 2000);
    add(32, 'older', {}, 30, START - 5000);
    const { pids } = ended();
    await directory().endOrphans(1);
    expect(pids()).toEqual([30, 31]);
  });

  it('never grows from a dead ID: not to a stranger\'s child, and it does not block a start', async () => {
    record({ descendants: [{ pid: 30, startMs: START + 1000 }] });
    // 30 was reused by someone else and that one ended too, leaving its child.
    add(40, 'server of a stranger', {}, 30, START + 30_000);
    add(41, 'left by claude', {}, 20, START + 500);
    const { kill } = ended();
    await expect(directory('win32').whatRuns(1)).resolves.toBeNull();
    await expect(directory().endOrphans(1)).resolves.toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it('is another process when the ID is the same and the start is not', async () => {
    record();
    add(20, 'somebody else', {}, 1, START + 30_000);
    add(21, 'its child', {}, 20, START + 31_000);
    await expect(directory().whatRuns(1)).resolves.toBeNull();
  });

  it.each([['the start time of the process cannot be read', { claudeStartMs: START }, null], ['its start time was never recorded', { claudeStartMs: null }, START]])(
    'is neither gone nor ours when %s: not ended, not checked off, until the user confirms', async (_name, more, listed) => {
      record({ ...more, unverified: true });
      add(20, '', { name: 'claude.exe' });
      processes[0].startMs = listed;
      const { kill } = ended();
      await expect(directory().whatRuns(1)).resolves.toMatchObject({ reason: expect.stringMatching(/20/), confirmable: true, launches: [{ generation: 1, instance: 1 }] });
      await expect(directory().endOrphans(1)).resolves.toBe(false);
      expect(kill).not.toHaveBeenCalled();
      await expect(directory().confirmStopped(1, [{ generation: 1, instance: 1 }])).resolves.toBe(true);
      await expect(directory().whatRuns(1)).resolves.toBeNull();
    },
  );

  it('does not come before a claude that certainly has the conversation open: that takes no confirmation', async () => {
    record({ claudeStartMs: null });
    add(20, '', { name: 'claude.exe' });
    add(60, `claude --resume ${ID}`);
    await expect(directory().whatRuns(1)).resolves.toMatchObject({ reason: expect.stringContaining('60'), confirmable: false });
    await expect(directory().confirmStopped(1, [{ generation: 1, instance: 1 }])).resolves.toBe(false);
  });

  it('counts a runner that is still starting, and not one that never did', async () => {
    file('1/spec-1.json', '{}');
    await expect(directory().whatRuns(1)).resolves.toMatchObject({ reason: expect.stringMatching(/starting/) });
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(path.join(root, 'g2-1', '1', 'spec-1.json'), old, old);
    await expect(directory().whatRuns(1)).resolves.toBeNull();
  });

  it('makes the check a runner could not make once, and writes it down beside its record', async () => {
    record({ unverified: true });
    add(41, 'left by claude', {}, 20, START + 500);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(directory().whatRuns(1)).resolves.toBeNull();
    await expect(directory().whatRuns(1)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'g2-1', '1', 'runner-1.json'), 'utf8')).unverified).toBe(true);
  });
});

describe('a conversation whose row is gone', () => {
  it('has the processes its runner recorded ended all the same', async () => {
    // Its own group, as a runner starts claude.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try {
      file('1/runner-1.json', JSON.stringify({ pid: null, startMs: null, claudePid: child.pid, claudeStartMs: START }));
      add(child.pid!, 'claude -p');
      const orphaned = new RunnerDirectory({
        root, dbGeneration: 2, platform: 'linux', uid: 1000, conversationIds: () => [], harnessesOf: () => processesOf(undefined),
        listProcesses: async () => processes,
        inspect: async () => new Map(),
      });
      await expect(orphaned.endOrphans(1)).resolves.toBe(true);
      await exited;
    } finally {
      child.kill('SIGKILL');
    }
  });
});

describe('the numbers named of a runner that holds the conversation', () => {
  const UNCONFIRMED = 'its runner is running (which of the processes are its own could not be confirmed, so no number is named)';
  const record = { pid: 60, startMs: START, claudePid: 61, claudeStartMs: START };
  let lock: Awaited<ReturnType<typeof holdConversationLock>>;

  beforeEach(async () => {
    file('1/runner-1.json', JSON.stringify(record));
    lock = await holdConversationLock(path.join(root, 'g2-1', RUNNER_FILES.lock), 1000);
  });
  afterEach(() => lock.close());

  const reason = async () => (await directory(resolveCurrentHostEnv().platform).whatRuns(1))!.reason;

  it('are those that are still the processes it recorded', async () => {
    add(60, 'runner');
    add(61, 'claude');
    await expect(reason()).resolves.toBe('its runner is running (pid 60, 61)');
  });

  it('leave out one whose number another process has now', async () => {
    add(60, 'runner');
    add(61, 'something else', {}, 1, START + 30_000);
    await expect(reason()).resolves.toBe('its runner is running (pid 60)');
  });

  it('leave out what is another user\'s, or whose owner cannot be told', async () => {
    add(60, 'runner', { owner: 'other' });
    add(61, 'claude', { owner: 'unknown' });
    await expect(reason()).resolves.toBe(UNCONFIRMED);
  });

  it('are none when every number was given to another process', async () => {
    add(60, 'something else', {}, 1, START + 30_000);
    add(61, 'something else', {}, 1, START + 30_000);
    await expect(reason()).resolves.toBe(UNCONFIRMED);
  });

  it('are none when the processes cannot be listed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unlistable = new RunnerDirectory({
      root, dbGeneration: 2, platform: resolveCurrentHostEnv().platform, uid: 1000, listProcesses: async () => { throw new Error('no list'); },
      inspect: async () => new Map(), conversationIds: () => [ID], harnessesOf: () => [claudeProcesses],
    });
    await expect(unlistable.whatRuns(1)).resolves.toMatchObject({ reason: UNCONFIRMED });
  });
});
