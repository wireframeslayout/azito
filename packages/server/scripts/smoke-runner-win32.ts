import { spawn, spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import esbuild from 'esbuild';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket, { createWebSocketStream } from 'ws';
import { AgentRunners } from '../src/agent/agentRunners';
import runnerRoutes from '../src/agent/runnerRoutes';
import { createRunnerRelay } from '../src/agent/runnerRelay';
import { AgentRunnerHost } from '../src/modules/sessions/host/AgentRunnerHost';
import { windowsTaskEnv } from '../src/modules/sessions/host/windowsTaskEnv';
import { RUNNER_RELAY_MODE, RUNNER_ROUTES_PREFIX } from '../src/shared/sessionRunner/agentWire';
import { runCommandSpec, runHostOf } from '../src/shared/exec/runCommandSpec';
import { resolveCurrentHostEnv, type HostEnv } from '../src/shared/os/hostEnv';
import { createSecretFileGuard } from '../src/shared/os/secretFileGuard';
import { createPowerShellRunner, INSPECT_SCRIPT, parseAclSnapshot, resolveWindowsPowerShellPath } from '../src/shared/os/windowsSecretFileGuard';
import { SchtasksClient, rawRunnerOf } from '../src/shared/os/taskScheduler/schtasks';
import { powershellEncodedArgs } from '../src/shared/os/shellDialect';
import { LocalRunnerHost } from '../src/modules/sessions/host/LocalRunnerHost';
import { claudeHostHarness, claudeProcesses } from '../src/modules/sessions/host/harness/claudeHostHarness';
import { runnerTaskName, runnerTaskXml } from '../src/modules/sessions/host/windowsLaunch';
import { readWindowsUserId } from '../src/modules/system/windowsHubService';
import type { OutputRecord } from '../src/shared/sessionRunner/protocol';

/**
 * How a session runner must be started on Windows so that it outlives the hub (#782), measured on a real Task Scheduler.
 * A "hub" runs as a task of its own; from inside it three processes are started: the runner through a one-shot task (the
 * way the product does it), a process through WMI's Win32_Process.Create, and a detached child. The hub's task is then
 * ended (`/End`, what stop / restart / update do). The script REPORTS which of the three are still there, and FAILS unless
 * the runner is: it must still take a message (through claude.cmd and cmd.exe, over its named pipe) and delete its own
 * task when it ends.
 *
 * Then the same through an AGENT (#785): an agent's routes and relay run in a task, the hub side starts a runner and talks to
 * it through them, the agent's task is ended and started again (its update or restart), and the hub finds the same runner.
 * Usage: tsx smoke-runner-win32.ts
 */

interface Others { parent: number; detached: number; wmi: number; wmiError: string }

const PARENT_TASK = 'AzitoSmokeRunnerParent';
const REF = { sessionId: 1, sessionGeneration: 1 };
const SERVER_ROOT = path.resolve(__dirname, '..');

const step = (message: string): void => console.log(`[smoke-runner] ${message}`);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function until(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    assert(Date.now() < deadline, `Timed out waiting for ${what}`);
    await sleep(200);
  }
}

function tools(hostEnv: HostEnv): { client: SchtasksClient; userId(): Promise<string>; systemRoot: string } {
  const systemRoot = hostEnv.systemRoot!;
  return {
    client: new SchtasksClient(rawRunnerOf((spec) => runCommandSpec(spec, { ...runHostOf(hostEnv), rawOutput: true })), hostEnv),
    userId: () => readWindowsUserId((spec) => runCommandSpec(spec, runHostOf(hostEnv)), systemRoot),
    systemRoot,
  };
}

function runnerHost(dir: string): LocalRunnerHost {
  const hostEnv = resolveCurrentHostEnv();
  return new LocalRunnerHost({
    root: path.join(dir, 'sessions'),
    dbGeneration: 2,
    platform: 'win32',
    uid: 0,
    env: process.env,
    guard: createSecretFileGuard('win32', process.env),
    runnerCommand: [process.execPath, path.join(dir, 'azito-runner.cjs')],
    hostHarnessOf: () => claudeHostHarness([path.join(dir, 'claude.cmd')]),
    harnessesOf: () => [claudeProcesses],
    listProcesses: async () => [],
    conversationIds: () => [],
    inspect: async () => new Map(),
    timing: { idleMs: 120_000, hublessMs: 120_000, hublessWorkMs: 120_000, maxOutputBytes: 1024 * 1024 },
    windows: tools(hostEnv),
  });
}

/** Build the runner bundle and a claude.cmd (as an npm install has) that runs the fake claude. */
async function prepare(dir: string): Promise<void> {
  await esbuild.build({ entryPoints: [path.join(SERVER_ROOT, 'src', 'runner', 'main.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(dir, 'azito-runner.cjs'), logLevel: 'warning' });
  fs.mkdirSync(path.join(dir, 'store'));
  fs.mkdirSync(path.join(dir, 'project dir (1)'));
  fs.copyFileSync(path.join(SERVER_ROOT, 'src', 'runner', 'testing', 'fakeClaude.js'), path.join(dir, 'fake.js'));
  fs.writeFileSync(path.join(dir, 'claude.js'), [
    `process.env.FAKE_CLAUDE_LOG = ${JSON.stringify(path.join(dir, 'fake.log'))};`,
    `process.env.FAKE_CLAUDE_STORE = ${JSON.stringify(path.join(dir, 'store'))};`,
    `require(${JSON.stringify(path.join(dir, 'fake.js'))});`,
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${path.join(dir, 'claude.js')}" %*\r\n`);
}

/** Runs inside the parent task: what the hub does, plus the two other ways to start a process. Then waits to be ended. */
async function parent(dir: string): Promise<void> {
  const cwd = path.join(dir, 'project dir (1)');
  const forever = "setInterval(() => {}, 1000)";
  const child = spawn(process.execPath, ['-e', forever], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  const commandLine = `"${process.execPath}" -e "${forever}"`;
  const wmi = `(Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${commandLine}' }).ProcessId`;
  const created = spawnSync(path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), powershellEncodedArgs(wmi), { encoding: 'utf-8' });
  fs.writeFileSync(path.join(dir, 'others.json'), JSON.stringify({ parent: process.pid, detached: child.pid, wmi: Number(created.stdout.trim()), wmiError: created.stderr }));
  await runnerHost(dir).launch({ ref: REF, instance: 1, cwd, args: ['--session-id', randomUUID()], configDir: null, launchSignature: 'smoke', env: {}, outputFrom: 0, schedulesUnknown: false, mcp: { config: '{"mcpServers":{}}', env: {}, directHost: '127.0.0.1' }, toolsUnavailable: (reason) => step(`without the hub's tools: ${reason}`) });
  setInterval(() => {}, 1000);
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function main(): Promise<void> {
  const hostEnv = resolveCurrentHostEnv();
  assert(hostEnv.platform === 'win32', 'This check runs on Windows only');
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito runner smoke ')));
  const { client, userId, systemRoot } = tools(hostEnv);
  const host = runnerHost(dir);
  const records: OutputRecord[] = [];
  let others: Others | null = null;
  try {
    await prepare(dir);
    const tsx = pathToFileURL(require.resolve('tsx')).href;
    await client.register(PARENT_TASK, runnerTaskXml([process.execPath, '--import', tsx, __filename, 'parent', dir], dir, await userId(), systemRoot));
    await client.start(PARENT_TASK);
    step('the parent task started');
    await until(() => host.hasStarted(REF, 1), 'the runner to start');
    others = JSON.parse(fs.readFileSync(path.join(dir, 'others.json'), 'utf-8'));
    await sleep(2000);
    await client.stop(PARENT_TASK);
    step('the parent task was ended');
    await sleep(5000);
    step(`after /End: WMI process ${others!.wmi > 0 && alive(others!.wmi) ? 'SURVIVED' : 'ended'}${others!.wmiError ? ` (${others!.wmiError.trim()})` : ''}`);
    step(`after /End: detached child ${alive(others!.detached) ? 'SURVIVED' : 'ended'}`);

    const { link } = await host.connect(REF, 1, 0, { onRecord: (record) => records.push(record), onPartial: () => {}, onSettings: () => {}, onWork: () => {}, onClose: () => {} });
    const receipt = await link.command({ id: randomUUID(), kind: 'user', text: 'hi' });
    assert(receipt.outcome === 'delivered', `The runner did not take the message: ${JSON.stringify(receipt)}`);
    await until(() => records.some((r) => r.data.type === 'result'), `the result (${await host.errorText(REF)})`);
    step('after /End: the one-shot task runner SURVIVED and took a message');
    link.shutdown();
    const name = runnerTaskName(path.join(dir, 'sessions', 'g2-1', '1'), 1);
    const deadline = Date.now() + 60_000;
    while ((await client.query(name)).exists) {
      assert(Date.now() < deadline, `The runner did not delete its task ${name}`);
      await sleep(500);
    }
    step('the runner ended and deleted its task');
  } finally {
    await cleanUp(dir, client, others);
  }
  await throughAnAgent();
}

const AGENT_TASK = 'AzitoSmokeRunnerAgent';
/** The folder of the agent's version that started the runner. */
const RELEASE = 'release-1';
const SCOPE = { hubId: randomUUID(), dbGeneration: 2 };

/** Runs inside the agent's task: what `agent/main.ts` registers for the runners, without the token. */
async function agent(dir: string): Promise<void> {
  const hostEnv = resolveCurrentHostEnv();
  const runners = new AgentRunners({
    hostEnv: { ...hostEnv, homeDir: dir },
    env: process.env,
    guard: createSecretFileGuard('win32', process.env),
    // As in an agent's release folder, which a later update removes while the runner goes on.
    runnerCommand: [process.execPath, path.join(dir, RELEASE, 'azito-runner.cjs')],
    claudeCommand: [path.join(dir, 'claude.cmd')],
    uid: 0,
    cgroup: null,
    logoutEndsRunners: async () => null,
    windows: windowsTaskEnv(hostEnv),
  });
  const app = Fastify();
  await app.register(websocket);
  await app.register(runnerRoutes, { runners });
  const relay = createRunnerRelay(runners);
  await app.register(async (scope) => {
    scope.get('/ws', { websocket: true }, (socket, request) => relay(socket, new URL(request.url, 'http://localhost').searchParams));
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ port: (app.server.address() as { port: number }).port, pid: process.pid }));
}

/** The hub's side, over HTTP and the relay. */
function hubOf(dir: string): AgentRunnerHost {
  const port = (): number => (JSON.parse(fs.readFileSync(path.join(dir, 'agent.json'), 'utf-8')) as { port: number }).port;
  return new AgentRunnerHost({
    serverName: 'smoke', ...SCOPE, conversationIds: () => [], harnessOf: () => ({ name: 'claude', everyAgentRunsIt: true }), timing: { idleMs: 120_000, hublessMs: 120_000, hublessWorkMs: 120_000, maxOutputBytes: 1024 * 1024 },
    agent: {
      runnerCall: async (op, body) => {
        const answer = await fetch(`http://127.0.0.1:${port()}${RUNNER_ROUTES_PREFIX}/${op}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        return { status: answer.status, body: await answer.json() };
      },
      connectRunnerRelay: (query) => new Promise((resolve, reject) => {
        const params = new URLSearchParams({ mode: RUNNER_RELAY_MODE, ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])) });
        const socket = new WebSocket(`ws://127.0.0.1:${port()}/ws?${params}`);
        socket.once('open', () => resolve(createWebSocketStream(socket)));
        socket.once('error', reject);
      }),
    },
  });
}

async function throughAnAgent(): Promise<void> {
  const hostEnv = resolveCurrentHostEnv();
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito agent smoke ')));
  const { client, userId, systemRoot } = tools(hostEnv);
  const host = hubOf(dir);
  const answering = path.join(dir, 'agent.json');
  let agentPid: number | null = null;
  const startAgent = async (): Promise<void> => {
    fs.rmSync(answering, { force: true });
    await client.start(AGENT_TASK);
    await until(() => fs.existsSync(answering), 'the agent to listen');
    agentPid = (JSON.parse(fs.readFileSync(answering, 'utf-8')) as { pid: number }).pid;
  };
  // `/End` ends only the conhost: the node below it is ended by its pid.
  const stopAgent = async (): Promise<void> => {
    await client.stop(AGENT_TASK);
    if (agentPid !== null) await endAll([agentPid]);
  };
  const send = async (records: OutputRecord[], text: string) => {
    const { link } = await host.connect(REF, 1, records.at(-1)?.seq ?? 0, { onRecord: (record) => records.push(record), onPartial: () => {}, onSettings: () => {}, onWork: () => {}, onClose: () => {} });
    const before = records.filter((r) => r.data.type === 'result').length;
    const receipt = await link.command({ id: randomUUID(), kind: 'user', text });
    assert(receipt.outcome === 'delivered', `The runner did not take the message: ${JSON.stringify(receipt)}`);
    await until(() => records.filter((r) => r.data.type === 'result').length > before, `the result (${await host.errorText(REF)})`);
    return link;
  };
  try {
    await prepare(dir);
    fs.mkdirSync(path.join(dir, RELEASE));
    fs.renameSync(path.join(dir, 'azito-runner.cjs'), path.join(dir, RELEASE, 'azito-runner.cjs'));
    const tsx = pathToFileURL(require.resolve('tsx')).href;
    await client.register(AGENT_TASK, runnerTaskXml([process.execPath, '--import', tsx, __filename, 'agent', dir], dir, await userId(), systemRoot));
    await startAgent();
    const cwd = path.join(dir, 'project dir (1)');
    await host.launch({ ref: REF, instance: 1, cwd, args: ['--session-id', randomUUID()], configDir: null, launchSignature: 'smoke', env: {}, outputFrom: 0, schedulesUnknown: false, mcp: null, toolsUnavailable: () => {} });
    await until(() => host.hasStarted(REF, 1), 'the runner to start through the agent');
    const records: OutputRecord[] = [];
    (await send(records, 'hi')).close();
    step('a runner started through the agent took a message');
    const kept = path.join(dir, '.azito', 'agent-sessions');
    for (const folder of [kept, path.join(kept, SCOPE.hubId, 'g2-1', '1')]) assertOnlyThisUser(folder);
    step('the conversation\'s folders are kept to this user');
    // The runner is one file read at its start: an update that removes the folder it came from leaves it working.
    fs.rmSync(path.join(dir, RELEASE), { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    assert(!fs.existsSync(path.join(dir, RELEASE)), 'The release folder is still there');
    await stopAgent();
    await sleep(5000);
    await startAgent();
    assert((await host.storedSessionIds()).includes(REF.sessionId), 'The restarted agent does not list the conversation');
    assert(await host.isRunning(REF.sessionId), 'The runner did not outlive the agent');
    const link = await send(records, 'again');
    step('the runner SURVIVED the agent\'s task being ended and its release folder being removed');
    link.shutdown();
    await until(async () => !(await host.isRunning(REF.sessionId)), 'the runner to end');
    await host.remove(REF.sessionId);
    assert((await host.storedSessionIds()).length === 0, 'The files of the conversation are still there');
    const name = runnerTaskName(path.join(dir, '.azito', 'agent-sessions', SCOPE.hubId, 'g2-1', '1'), 1);
    await until(async () => !(await client.query(name)).exists, `the task ${name} to be gone`, 60_000);
    step('its files and its task are gone');
  } finally {
    await tidy('the agent', async () => {
      await stopAgent();
      await client.delete(AGENT_TASK);
    });
    const session = path.join(dir, '.azito', 'agent-sessions', SCOPE.hubId, 'g2-1', '1');
    // A runner left by a failed step holds its folders.
    await tidy('the runner', async () => {
      await endAll(recordedPids(path.join(session, 'runner-1.json')));
      const name = runnerTaskName(session, 1);
      if ((await client.query(name)).exists) await client.delete(name);
    });
    await removeFolder(dir);
  }
}

/**
 * Only this user is allowed in. The owner is not looked at: what an elevated process makes below a protected folder is
 * owned by Administrators (this runner's account), who could take it anyway.
 */
function assertOnlyThisUser(folder: string): void {
  const run = createPowerShellRunner(resolveWindowsPowerShellPath(process.env), process.env);
  const seen = parseAclSnapshot(run(INSPECT_SCRIPT, folder));
  const allowed = seen.entries.filter((e) => e.type === 'Allow');
  assert(allowed.length > 0 && allowed.every((e) => e.sid === seen.currentSid), `Others can reach ${folder}: ${JSON.stringify(seen)}`);
}

/** A failure while cleaning up is told and does not take the place of the check's own. */
async function tidy(what: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (err) {
    step(`warning: could not clean up ${what}: ${(err as Error).message}`);
  }
}

const removeFolder = (dir: string): Promise<void> => tidy(dir, async () => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
});

async function endAll(pids: number[]): Promise<void> {
  for (const pid of pids) if (alive(pid)) process.kill(pid);
  await until(() => !pids.some(alive), 'the started processes to end', 30_000);
}

/** The runner and its claude, as the runner recorded them. */
function recordedPids(record: string): number[] {
  if (!fs.existsSync(record)) return [];
  const { pid, claudePid } = JSON.parse(fs.readFileSync(record, 'utf-8')) as { pid: number | null; claudePid: number | null };
  return [claudePid, pid].filter((p): p is number => p !== null && p > 0);
}

/**
 * Ends every process this check started (by the pid it was given: the parent node and the powershell above it outlive
 * `/End`, which ends only the conhost) and waits until they are gone, so that the folder can be removed.
 */
async function cleanUp(dir: string, client: SchtasksClient, others: Others | null): Promise<void> {
  await tidy('the started processes', async () => {
    const started = [others?.parent, others?.wmi, others?.detached].filter((pid): pid is number => pid !== undefined && pid > 0);
    await endAll([...started, ...recordedPids(path.join(dir, 'sessions', 'g2-1', '1', 'runner-1.json'))]);
  });
  await tidy(PARENT_TASK, async () => {
    if ((await client.query(PARENT_TASK)).exists) await client.delete(PARENT_TASK);
  });
  // What is above them (the task's powershell) ends right after its child.
  await removeFolder(dir);
}

const run = process.argv[2] === 'parent' ? parent(process.argv[3]) : process.argv[2] === 'agent' ? agent(process.argv[3]) : main();
run.catch((err) => {
  console.error(err);
  process.exit(1);
});
