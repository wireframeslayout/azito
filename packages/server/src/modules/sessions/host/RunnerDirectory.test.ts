// Which processes count as a conversation's claude, and which of them may be ended.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessEntry } from '../../../shared/os/processList';
import { RunnerDirectory } from './RunnerDirectory';
import type { ProcessInfo } from './processInspect';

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
    await expect(directory(platform as NodeJS.Platform).whatRuns(1)).resolves.toContain('50');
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

  it('cannot be ruled out when its command line cannot be read', async () => {
    add(50, '', { name: 'claude.exe' });
    add(51, '', { name: 'svchost.exe' });
    add(52, '', { name: 'claude.exe', owner: 'other' });
    await expect(directory('win32').whatRuns(1)).resolves.toMatch(/cannot read.*50/);
    processes.shift();
    await expect(directory('win32').whatRuns(1)).resolves.toBeNull();
  });
});

describe('what a runner recorded', () => {
  it('finds a grandchild of claude on Windows after its parent is gone', async () => {
    file('1/runner-1.json', JSON.stringify({ pid: 10, startMs: START, claudePid: 20, claudeStartMs: START, descendants: [{ pid: 30, startMs: START + 1000 }] }));
    add(40, 'node server.js', {}, 30, START + 2000);
    await expect(directory('win32').whatRuns(1)).resolves.toContain('40');
  });

  it('counts a runner that is still starting, and not one that never did', async () => {
    file('1/spec-1.json', '{}');
    await expect(directory().whatRuns(1)).resolves.toMatch(/starting/);
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(path.join(root, 'g2-1', '1', 'spec-1.json'), old, old);
    await expect(directory().whatRuns(1)).resolves.toBeNull();
  });
});
