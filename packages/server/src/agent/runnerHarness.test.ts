// The harness a request names, on the agent: without one it is Claude Code, and one this agent does not have starts and
// ends nothing while what only looks is still answered.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCurrentHostEnv } from '../shared/os/hostEnv';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { AgentRunners } from './agentRunners';
import runnerRoutes from './runnerRoutes';

const SCOPE = { hubId: '00000000-0000-4000-8000-000000000000', dbGeneration: 2 };
const CONVERSATION = '9f1c2b7e-0000-4000-8000-000000000000';
const LAUNCH = {
  ...SCOPE, ref: { sessionId: 4, sessionGeneration: 1 }, instance: 1, args: [], configDir: null, env: {}, launchSignature: '', outputFrom: 0, mcp: null,
  timing: { idleMs: 1000, hublessMs: 1000, hublessWorkMs: 1000, maxOutputBytes: 1000 },
};

let home: string;
let app: FastifyInstance;
let other: ChildProcess | null = null;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-harness-'));
  const hostEnv = { ...resolveCurrentHostEnv(), homeDir: home };
  app = Fastify();
  await app.register(runnerRoutes, {
    runners: new AgentRunners({
      hostEnv, env: { CLAUDE_CONFIG_DIR: '/conf' }, guard: createSecretFileGuard(hostEnv.platform, process.env), uid: process.getuid?.() ?? 0,
      runnerCommand: [process.execPath, '-e', ''], claudeCommand: ['claude'], cgroup: null, logoutEndsRunners: async () => null,
    }),
  });
});

afterEach(async () => {
  other?.kill('SIGKILL');
  other = null;
  await app.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const post = async (op: string, payload: object) => {
  const response = await app.inject({ method: 'POST', url: `/api/runners/${op}`, payload });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
};
const sessions = () => path.join(home, '.azito', 'agent-sessions', SCOPE.hubId);
const about = { ...SCOPE, sessionId: 4, conversationIds: [CONVERSATION] };

describe.skipIf(process.platform === 'win32')('the harness of a request', () => {
  it('is Claude Code when a hub from before it names none, and is told back', async () => {
    expect((await post('launch', { ...LAUNCH, cwd: home })).body).toMatchObject({ harness: 'claude' });
    expect(await post('harness-home', { harness: 'claude' })).toEqual({ status: 200, body: { configDir: '/conf' } });
  });

  it.each([
    ['launch', () => ({ ...LAUNCH, cwd: home, harness: 'other' })],
    ['end-orphans', () => ({ ...about, harness: 'other' })],
    ['end-claudes', () => ({ harness: 'other', conversationIds: [CONVERSATION], processes: [] })],
    ['harness-home', () => ({ harness: 'other' })],
  ] as [string, () => object][])('is refused for one this agent does not have: %s', async (op, payload) => {
    expect(await post(op, payload())).toMatchObject({ status: 409, body: { code: 'harness_unsupported' } });
    expect(fs.existsSync(sessions())).toBe(false);
  });

  it('is looked for as any program that names the conversation when this agent does not have it', async () => {
    other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', CONVERSATION], { stdio: 'ignore' });
    await new Promise((resolve) => other!.once('spawn', resolve));
    expect((await post('what-runs', about)).body.running).toBeNull();
    expect((await post('what-runs', { ...about, harness: 'other' })).body.running).not.toBeNull();
    expect((await post('open-elsewhere', { ...about, harness: 'other' })).body.running).not.toBeNull();
    expect(await post('confirm-stopped', { ...about, harness: 'other', launches: [] })).toMatchObject({ status: 200, body: { confirmed: false } });
  });
});
