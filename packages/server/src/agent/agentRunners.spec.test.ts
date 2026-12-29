// The program, arguments and environment a runner is told to start: the same bytes on every version of the hub.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunnerSpec } from '../shared/sessionRunner/protocol';
import { AgentRunners } from './agentRunners';

const SCOPE = { hubId: '00000000-0000-4000-8000-000000000000', dbGeneration: 2 };
const timing = { idleMs: 1000, hublessMs: 1000, hublessWorkMs: 120_000, maxOutputBytes: 1000 };

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-spec-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const HOST_ENV = {
  HOME: '/h', PATH: '/bin', LC_ALL: 'C.UTF-8', ANTHROPIC_API_KEY: 'key', HTTPS_PROXY: 'http://proxy', USERPROFILE: 'C:\\u',
  CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDECODE: '1', AZITO_UI_TOKEN: 'ui', NO_PROXY: 'localhost',
};

async function specOf(platform: 'linux' | 'win32', configDir: string | null): Promise<{ spec: RunnerSpec; mcpFile: string }> {
  const runners = new AgentRunners({
    hostEnv: { platform, homeDir: home } as never, env: HOST_ENV, uid: process.getuid?.() ?? 0,
    guard: { writeSecretFile: (file: string, content: string) => fs.writeFileSync(file, content), ensureProtectedDir: (dir: string) => fs.mkdirSync(dir, { recursive: true }) } as never,
    runnerCommand: [process.execPath, '-e', ''], claudeCommand: ['claude'], cgroup: null, logoutEndsRunners: async () => null,
    windows: platform === 'win32'
      ? { client: { register: async () => {}, start: async () => {} } as never, systemRoot: 'C:\\Windows', userId: async () => 'PC\\u' }
      : undefined,
  });
  await runners.launch(SCOPE, timing, {
    ref: { sessionId: 4, sessionGeneration: 1 }, instance: 1, cwd: platform === 'win32' ? 'C:\\work' : home, args: ['-p', '--session-id', 'id-1'], configDir,
    env: { AZITO_URL: 'http://hub.test:3001', AZITO_PREFIX: '' }, launchSignature: 'signature', outputFrom: 0, schedulesUnknown: false,
    mcp: { config: '{}', env: { AZITO_SESSION_TOKEN: 'token' }, directHost: 'tools.test' },
  });
  const dir = path.join(home, '.azito', 'agent-sessions', SCOPE.hubId, 'g2-4', '1');
  return { spec: JSON.parse(fs.readFileSync(path.join(dir, 'spec-1.json'), 'utf8')) as RunnerSpec, mcpFile: path.join(dir, 'mcp.json') };
}

const OWN = { AZITO_URL: 'http://hub.test:3001', AZITO_PREFIX: '', AZITO_SESSION_TOKEN: 'token' };
const KEPT = { HOME: '/h', PATH: '/bin', LC_ALL: 'C.UTF-8', ANTHROPIC_API_KEY: 'key', HTTPS_PROXY: 'http://proxy' };
const DIRECT = 'localhost,hub.test,tools.test';

describe.skipIf(process.platform === 'win32')('what a runner is told to start', () => {
  it('on Unix', async () => {
    const { spec, mcpFile } = await specOf('linux', '/conf');
    expect(spec.command).toEqual(['claude']);
    expect(spec.args).toEqual(['-p', '--session-id', 'id-1', '--mcp-config', mcpFile]);
    expect(spec.launchSignature).toBe('signature');
    expect(spec.env).toEqual({ ...KEPT, ...OWN, CLAUDE_CONFIG_DIR: '/conf', NO_PROXY: DIRECT, no_proxy: DIRECT });
  });

  it('on Windows', async () => {
    const { spec, mcpFile } = await specOf('win32', null);
    expect(spec.command).toEqual(['claude']);
    expect(spec.args).toEqual(['-p', '--session-id', 'id-1', '--mcp-config', mcpFile]);
    expect(spec.env).toEqual({ ...KEPT, ...OWN, USERPROFILE: 'C:\\u', NO_PROXY: DIRECT });
  });
});
