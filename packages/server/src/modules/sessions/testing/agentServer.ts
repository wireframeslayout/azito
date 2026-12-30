// The fixture's conversations on an agent server: an agent's runner routes and relay in this process, and the server every
// test calls 'local' registered as that agent. Its runner folder is a link to the hub's, so a test looks at the same files.
import fs from 'fs';
import { EventEmitter } from 'events';
import path from 'path';
import { randomBytes } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { agentAuthHook } from '../../../agent/authHook';
import hostRoutes from '../../../agent/hostRoutes';
import fileOpsRoutes from '../../../agent/fileOpsRoutes';
import processRoutes from '../../../agent/processRoutes';
import runnerRoutes from '../../../agent/runnerRoutes';
import agentRoutes from '../../../agent/routes';
import { readHubId } from '../host/hubId';
import { faultyNetwork, type FaultyNetwork } from './faultyNetwork';
import { createRunnerRelay } from '../../../agent/runnerRelay';
import { AgentRunners } from '../../../agent/agentRunners';
import { runCommandSpec, runHostOf } from '../../../shared/exec/runCommandSpec';
import { LocalFileOps, localFileOpsHost } from '../../../shared/fs/LocalFileOps';
import { listProcessesWith } from '../../../shared/os/processList';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { initSecretBox, seal } from '../../../shared/crypto/SecretBox';
import { openDatabase } from '../../../shared/db/Database';

/** What the agent needs of a fixture (sessionHarness.ts). */
interface Fixture {
  root: string;
  dataDir: string;
  fakeClaude: string;
}

export interface TestAgent {
  app: FastifyInstance;
  runnerCommand: string[];
  /** What the hub reaches the agent through. */
  network: FaultyNetwork;
  /** Answer as an agent from before harness names: it has no `harness-home`. */
  predatesHarnessNames: boolean;
  /** Start what it is asked to, and lose the answer on the way. */
  losesLaunchReply: boolean;
  /** Answer `end-orphans` as an agent that does not have the harness. */
  refusesEndOrphans: boolean;
  /** How many starts it was asked for. */
  launches: number;
}

/** Starts the agent of a fixture and registers it in the fixture's database. */
export async function startTestAgent(fixture: Fixture, runnerCommand: string[]): Promise<TestAgent> {
  const hostEnv = { ...resolveCurrentHostEnv(), homeDir: fixture.root };
  const guard = createSecretFileGuard(hostEnv.platform, process.env);
  const token = randomBytes(16).toString('hex');
  const app = Fastify({ forceCloseConnections: true });
  const agent = { app, runnerCommand, predatesHarnessNames: false, losesLaunchReply: false, refusesEndOrphans: false, launches: 0 } as unknown as TestAgent;
  const run = runHostOf(hostEnv);
  await app.register(websocket);
  // For `/api/run` (git), registered as agent/main.ts does it.
  await app.register(agentRoutes, {
    agentVersion: 'test', startedAt: Date.now(), agentEventBus: new EventEmitter(), browserSessionManager: {} as never,
    bindAddress: '127.0.0.1', homeDir: fixture.root, hostProfile: { platform: 'linux', arch: 'x64' }, runHost: run,
  });
  app.addHook('onRequest', agentAuthHook((header) => header === `Bearer ${token}`));
  await app.register(hostRoutes, { host: { platform: hostEnv.platform, arch: hostEnv.arch, shell: '/bin/sh', homeDir: fixture.root, tmpDir: hostEnv.tmpDir, execPath: process.execPath } });
  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/api/runners/launch') agent.launches += 1;
    if (agent.predatesHarnessNames && request.url === '/api/runners/harness-home') return reply.status(404).send({ error: 'Not Found' });
    if (agent.refusesEndOrphans && request.url === '/api/runners/end-orphans') {
      return reply.status(409).send({ error: 'This agent cannot run conversations of the harness "other"', code: 'harness_unsupported' });
    }
  });
  app.addHook('onSend', async (request) => {
    if (agent.losesLaunchReply && request.url === '/api/runners/launch') request.raw.socket.destroy();
  });
  await app.register(fileOpsRoutes, { ops: new LocalFileOps(localFileOpsHost(hostEnv)) });
  await app.register(processRoutes, { listProcesses: () => listProcessesWith(hostEnv.platform, (spec) => runCommandSpec(spec, run)) });
  const runners = new AgentRunners({
    hostEnv, env: process.env, guard, uid: process.getuid!(), cgroup: null, logoutEndsRunners: async () => null,
    get runnerCommand() { return agent.runnerCommand; },
    claudeCommand: [process.execPath, fixture.fakeClaude],
  });
  await app.register(runnerRoutes, { runners });
  const relay = createRunnerRelay(runners);
  await app.register(async (scope) => {
    scope.get('/ws', { websocket: true }, (socket, request) => relay(socket, new URL(request.url, 'http://localhost').searchParams));
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  agent.network = await faultyNetwork((app.server.address() as { port: number }).port);
  register(fixture, token, agent.network.port);
  return agent;
}

function register(fixture: Fixture, token: string, port: number): void {
  const hostEnv = resolveCurrentHostEnv();
  const guard = createSecretFileGuard(hostEnv.platform, process.env);
  initSecretBox(path.join(fixture.dataDir, 'master.key'), guard);
  const db = openDatabase(path.join(fixture.dataDir, 'data.db'), { secretFileGuard: guard });
  db.prepare("UPDATE servers SET type = 'agent', host = '127.0.0.1', agent_port = ?, agent_token = ?, host_platform = 'linux', host_arch = 'x64' WHERE name = 'local'")
    .run(port, seal(token));
  db.close();
  const hubId = readHubId(fixture.dataDir);
  const sessions = path.join(fixture.dataDir, 'sessions');
  const onAgent = path.join(fixture.root, '.azito', 'agent-sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(onAgent, { recursive: true });
  fs.symlinkSync(sessions, path.join(onAgent, hubId));
}
