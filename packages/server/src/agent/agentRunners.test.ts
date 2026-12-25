// The session runners of a Windows agent: started through the Task Scheduler (a task of their own, so that they outlive the
// agent's), listed like any agent's, and their tasks removed with their files.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRunners } from './agentRunners';

const SCOPE = { hubId: '00000000-0000-4000-8000-000000000000', dbGeneration: 2 };
const timing = { idleMs: 1000, hublessMs: 1000, maxOutputBytes: 1000 };

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-win-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function windowsAgent() {
  const client = { register: vi.fn(async () => {}), start: vi.fn(async () => {}), delete: vi.fn(async () => {}) };
  const runners = new AgentRunners({
    hostEnv: { platform: 'win32', homeDir: home } as never, env: {}, uid: 0,
    guard: { writeSecretFile: (file: string, content: string) => fs.writeFileSync(file, content) } as never,
    runnerCommand: ['node.exe', 'azito-runner.cjs'], claudeCommand: ['claude'], cgroup: null, logoutEndsRunners: async () => null,
    windows: { client: client as never, systemRoot: 'C:\\Windows', userId: async () => 'PC\\u' },
  });
  return { runners, client };
}

const request = {
  // A Windows path: the task names it.
  ref: { sessionId: 4, sessionGeneration: 1 }, instance: 1, cwd: 'C:\\work', args: [], configDir: null, launchSignature: '', outputFrom: 0, mcp: null,
};

describe('a Windows agent', () => {
  it('starts a runner as a task of its own, lists it, and removes the task with the files', async () => {
    const { runners, client } = windowsAgent();
    await runners.launch(SCOPE, timing, request);
    expect(client.register).toHaveBeenCalledWith(expect.stringMatching(/^AzitoRunner-[0-9a-f]{16}-1$/), expect.stringContaining('PC\\u'));
    expect(client.start).toHaveBeenCalled();
    expect(await runners.stored(SCOPE)).toEqual([4]);
    // The fake task never ran: what it would have recorded is written as "ended", so that nothing is taken to hold it.
    const dir = path.join(home, '.azito', 'agent-sessions', SCOPE.hubId, 'g2-4', '1');
    fs.writeFileSync(path.join(dir, 'runner-1.json'), JSON.stringify({ pid: null, startMs: null, claudePid: null, claudeStartMs: null }));
    fs.rmSync(path.join(dir, 'spec-1.json'));
    await runners.host(SCOPE).remove(4);
    expect(client.delete).toHaveBeenCalledWith(expect.stringMatching(/^AzitoRunner-[0-9a-f]{16}-1$/));
    expect(await runners.stored(SCOPE)).toEqual([]);
  });
});
