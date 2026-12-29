// The session runners of a Windows agent: started through the Task Scheduler (a task of their own, so that they outlive the
// agent's), listed like any agent's, and their tasks removed with their files.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRunners } from './agentRunners';

const SCOPE = { hubId: '00000000-0000-4000-8000-000000000000', dbGeneration: 2 };
const timing = { idleMs: 1000, hublessMs: 1000, hublessWorkMs: 120_000, maxOutputBytes: 1000 };

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-win-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function windowsAgent() {
  const client = {
    register: vi.fn(async () => {}), start: vi.fn(async () => {}), delete: vi.fn(async () => {}),
    query: vi.fn(async () => ({ exists: true })),
  };
  const ensureProtectedDir = vi.fn((dir: string) => { fs.mkdirSync(dir, { recursive: true }); });
  const runners = new AgentRunners({
    hostEnv: { platform: 'win32', homeDir: home } as never, env: {}, uid: 0,
    guard: { writeSecretFile: (file: string, content: string) => fs.writeFileSync(file, content), ensureProtectedDir } as never,
    runnerCommand: ['node.exe', 'azito-runner.cjs'], claudeCommand: ['claude'], cgroup: null, logoutEndsRunners: async () => null,
    windows: { client: client as never, systemRoot: 'C:\\Windows', userId: async () => 'PC\\u' },
  });
  return { runners, client, ensureProtectedDir };
}

const request = {
  // A Windows path: the task names it.
  ref: { sessionId: 4, sessionGeneration: 1 }, instance: 1, cwd: 'C:\\work', args: [], configDir: null, launchSignature: '', env: {}, outputFrom: 0, schedulesUnknown: false, mcp: null,
};

/** The fake task never ran: what it would have recorded is written as "ended", so that nothing is taken to hold it. */
function ended(): void {
  const dir = path.join(home, '.azito', 'agent-sessions', SCOPE.hubId, 'g2-4', '1');
  fs.writeFileSync(path.join(dir, 'runner-1.json'), JSON.stringify({ pid: null, startMs: null, claudePid: null, claudeStartMs: null }));
  fs.rmSync(path.join(dir, 'spec-1.json'));
}

describe('a Windows agent', () => {
  // The folder is outside the agent's own, and a mode means nothing to Windows.
  it('keeps the conversations in a folder only the user reaches, before anything is started', async () => {
    const { runners, client, ensureProtectedDir } = windowsAgent();
    await runners.launch(SCOPE, timing, request);
    expect(ensureProtectedDir).toHaveBeenCalledWith(path.join(home, '.azito', 'agent-sessions'));
    expect(ensureProtectedDir.mock.invocationCallOrder[0]).toBeLessThan(client.register.mock.invocationCallOrder[0]);
  });

  // The CLI's tools file holds a key, and may be the first thing ever written there.
  it('protects the folder before the key of a CLI window is written', () => {
    const { runners, ensureProtectedDir } = windowsAgent();
    const file = runners.writeCliTools(SCOPE, 4, '{}');
    expect(ensureProtectedDir).toHaveBeenCalledWith(path.join(home, '.azito', 'agent-sessions'));
    expect(fs.readFileSync(file, 'utf8')).toBe('{}');
  });

  it('keeps the files, to try again, when a task cannot be removed', async () => {
    const { runners, client } = windowsAgent();
    await runners.launch(SCOPE, timing, request);
    ended();
    client.delete.mockRejectedValueOnce(new Error('access denied'));
    await runners.host(SCOPE).remove(4);
    expect(await runners.stored(SCOPE)).toEqual([4]);
    await runners.host(SCOPE).remove(4);
    expect(await runners.stored(SCOPE)).toEqual([]);
  });

  it('asks nothing to be removed of a task that is not there', async () => {
    const { runners, client } = windowsAgent();
    await runners.launch(SCOPE, timing, request);
    ended();
    client.query.mockResolvedValueOnce({ exists: false });
    await runners.host(SCOPE).remove(4);
    expect(client.delete).not.toHaveBeenCalled();
    expect(await runners.stored(SCOPE)).toEqual([]);
  });

  it('starts a runner as a task of its own, lists it, and removes the task with the files', async () => {
    const { runners, client } = windowsAgent();
    await runners.launch(SCOPE, timing, request);
    expect(client.register).toHaveBeenCalledWith(expect.stringMatching(/^AzitoRunner-[0-9a-f]{16}-1$/), expect.stringContaining('PC\\u'));
    expect(client.start).toHaveBeenCalled();
    expect(await runners.stored(SCOPE)).toEqual([4]);
    ended();
    await runners.host(SCOPE).remove(4);
    expect(client.delete).toHaveBeenCalledWith(expect.stringMatching(/^AzitoRunner-[0-9a-f]{16}-1$/));
    expect(await runners.stored(SCOPE)).toEqual([]);
  });
});
