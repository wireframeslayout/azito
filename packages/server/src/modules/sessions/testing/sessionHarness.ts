// A hub's conversation part on a throwaway database, with real runner processes and a fake `claude`. Used in-process by
// the tests and by `hubRole.ts`, a process of its own that the fault tests kill.
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { KeyedMutex } from '../../../shared/keyedMutex';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { openDatabase } from '../../../shared/db/Database';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { initSecretBox } from '../../../shared/crypto/SecretBox';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { listProcessesWith } from '../../../shared/os/processList';
import { runCommandSpec, runHostOf } from '../../../shared/exec/runCommandSpec';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { TransportFactory } from '../../servers/transport/TransportFactory';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import type { ResourceGuard } from '../../servers/resources/ResourceGuard';
import type { TranscriptSourceProvider } from '../../transcripts/sources/TranscriptSourceProvider';
import { ClaudeTranscriptSource } from '../../transcripts/sources/ClaudeTranscriptSource';
import { LocalTranscriptSource } from '../../transcripts/sources/LocalTranscriptSource';
import { createSessions, type Sessions, type SessionsDeps } from '../createSessions';
import { ThreadConversations } from '../../threads/ThreadConversations';
import { startTestAgent, type TestAgent } from './agentServer';
import type { ConversationTools } from '../ConversationTools';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
import type { StopGate } from '../stopGate';
import type { ISessionTerminal } from '../terminal/ISessionTerminal';
import type { CgroupProbe } from '../host/posixLaunch';
import type { RunnerTiming } from '../host/LocalRunnerHost';
import type { SessionWaiting } from '../SessionEvents';
import type { BlockedReason } from '../../system/generation/ConfirmationGate';

const SRC = path.resolve(__dirname, '../../..');
const tsx = pathToFileURL(require.resolve('tsx')).href;

export interface Fixture {
  root: string;
  project: string;
  dataDir: string;
  fakeLog: string;
  fakeStore: string;
  fakeClaude: string;
}

/** Folders, a registered project (id 1) and the fake claude. */
export function createFixture(): Fixture {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-sessions-')));
  const fixture: Fixture = {
    root,
    project: path.join(root, 'project'),
    dataDir: path.join(root, 'data'),
    fakeLog: path.join(root, 'fake.log'),
    fakeStore: path.join(root, 'store'),
    fakeClaude: path.join(root, 'claude.js'),
  };
  for (const dir of [fixture.project, fixture.dataDir, fixture.fakeStore, path.join(root, '.claude')]) fs.mkdirSync(dir);
  fs.writeFileSync(fixture.fakeClaude, [
    `process.env.FAKE_CLAUDE_LOG = ${JSON.stringify(fixture.fakeLog)};`,
    `process.env.FAKE_CLAUDE_STORE = ${JSON.stringify(fixture.fakeStore)};`,
    `require(${JSON.stringify(path.join(SRC, 'runner/testing/fakeClaude.js'))});`,
  ].join('\n'));
  const db = openDb(fixture);
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  new SqliteProjectServerRepository(db).upsert({ projectId: 1, serverName: 'local', workingDirectory: fixture.project, tmuxSession: 'azito', branch: null, inputPolicy: 'deny', distributeCode: false, distributionRepositoryId: null });
  db.close();
  return fixture;
}

export function openDb(fixture: Fixture): ReturnType<typeof openDatabase> {
  const env = resolveCurrentHostEnv();
  return openDatabase(path.join(fixture.dataDir, 'data.db'), { secretFileGuard: createSecretFileGuard(env.platform, process.env) });
}

export interface HarnessOptions {
  composeReferences?: SessionsDeps['composeReferences'];
  answerContinued?: SessionsDeps['answerContinued'];
  timing?: Partial<RunnerTiming>;
  /** Start runners that end themselves at the point named in the fixture's `crash-runner` file. */
  crashableRunner?: boolean;
  maxRunners?: number;
  /** How many chats may run at once per server; read on every check (null = unlimited). Takes precedence over `maxRunners`. */
  maxChatsOf?: (serverName: string) => number | null;
  /** False: the hub has started and has not picked anything up yet. */
  recover?: boolean;
  /** Told of each thread a conversation's archiving changed. */
  threadChanged?: (threadId: number) => void;
  /** Told of each request that starts waiting for the user. */
  waiting?: (event: SessionWaiting) => void;
  /** The hub as a systemd service; not set: not in one (the tests never depend on where they run). */
  cgroup?: CgroupProbe;
  /** Runs while a start is checking the machine's resources. */
  duringStartCheck?: () => void | Promise<void>;
  /** The lock a server is removed or changed under; the test takes it to stand in for those routes. */
  serverLock?: KeyedMutex;
  mutex?: KeyedMutex;
  tools?: (db: ReturnType<typeof openDatabase>) => ConversationTools;
  claudeEnv?: SessionsDeps['claudeEnv'];
  cliStarts?: (db: ReturnType<typeof openDatabase>) => { settle(serverName: string): Promise<boolean> };
  secretFileGuard?: SecretFileGuard;
  terminal?: (db: ReturnType<typeof openDatabase>, gate: StopGate) => ISessionTerminal;
  appControlBlocksMisao?: SessionsDeps['appControlBlocksMisao'];
  /** Where an agent server reaches the hub. */
  publicHubEndpoint?: { url: string; host: string } | null;
  warn?: (message: string) => void;
  /** Told of each look for a conversation's file, before it is answered; it may refuse. */
  lookingIn?: (configDir: string | null) => void;
  /** What holds runs back (an upgrade not confirmed yet). */
  blocked?: () => BlockedReason | null;
  /** Rejects for a project that is being deleted. */
  assertProjectOpen?: (projectId: number) => void;
  folders?: SessionsDeps['folders'];
}

export function runnerCommandOf(crashable: boolean): string[] {
  return [process.execPath, '--import', tsx, path.join(SRC, crashable ? 'runner/testing/crashRunner.ts' : 'runner/main.ts')];
}

const NO_TOOLS: ConversationTools = {
  grant: () => ({ mcpConfig: '{"mcpServers":{}}', env: {}, allowedTools: [], directHost: '127.0.0.1' }),
  runnerEnded: () => {},
  archived: () => {},
  runnerAlive: () => {},
  cliGrant: () => ({ mcpConfig: '{"mcpServers":{}}', allowedTools: [], directHost: '127.0.0.1' }),
  cliAlive: () => {},
  handedBack: () => {},
};

const unused = async (): Promise<never> => { throw new Error('This test has no terminal'); };
const NO_TERMINAL: ISessionTerminal = { open: unused, locate: unused, exists: unused, mayStillBeOpen: unused, find: unused, inspect: unused, end: unused, close: unused };

/** The fake claude's files as conversation logs: every one of the fixture's project. */
function fakeTranscripts(fixture: Fixture) {
  const fileOf = (id: string) => path.join(fixture.fakeStore, `${id}.jsonl`);
  const statOf = (id: string) => (fs.existsSync(fileOf(id)) ? fs.statSync(fileOf(id)) : null);
  // The fake's store is a folder of the fixture: read as one project's.
  const records = new LocalTranscriptSource(new ClaudeTranscriptSource(fixture.root));
  return {
    agentType: 'claude',
    readSession: (id: string, offset?: number) => records.readSession(id, offset),
    readSessionBefore: (id: string, before: number) => records.readSessionBefore(id, before),
    sessionExists: async (id: string) => fs.existsSync(fileOf(id)),
    getSessionCwd: async (id: string) => records.getSessionCwd(id),
    getSessionTailState: async (id: string) => records.getSessionTailState(id),
    runningBackground: async (id: string, since: number) => records.runningBackground(id, since),
    getSessionMtimeMs: async (id: string) => statOf(id)?.mtimeMs ?? null,
    getSessionCreatedMs: async (id: string) => statOf(id)?.birthtimeMs ?? null,
    listSessions: async () => fs.readdirSync(fixture.fakeStore).filter((name) => name.endsWith('.jsonl'))
      .map((name) => ({ sessionId: name.slice(0, -'.jsonl'.length), cwd: fixture.project, mtimeMs: statOf(name.slice(0, -'.jsonl'.length))!.mtimeMs })),
  };
}

export function sessionsDeps(fixture: Fixture, db: ReturnType<typeof openDatabase>, options: HarnessOptions = {}): SessionsDeps {
  // A home of its own, where Claude Code has been run before: nothing here depends on this machine's ~/.claude.
  const hostEnv = { ...resolveCurrentHostEnv(), homeDir: fixture.root };
  const serverRepo = new SqliteServerRepository(db, null);
  // The agent's token is stored sealed (a hub in a process of its own opens it too).
  if (ON_AGENT) initSecretBox(path.join(fixture.dataDir, 'master.key'), createSecretFileGuard(hostEnv.platform, process.env));
  return {
    db,
    dataDir: fixture.dataDir,
    cgroup: options.cgroup ?? null,
    hostEnv,
    env: process.env,
    secretFileGuard: options.secretFileGuard ?? createSecretFileGuard(hostEnv.platform, process.env),
    runnerCommand: runnerCommandOf(options.crashableRunner ?? false),
    claudeCommand: [process.execPath, fixture.fakeClaude],
    mutex: options.mutex ?? new KeyedMutex(),
    terminal: (gate) => options.terminal?.(db, gate) ?? NO_TERMINAL,
    timing: { idleMs: 60_000, hublessMs: 60_000, hublessWorkMs: 120_000, maxOutputBytes: 1024 * 1024, ...options.timing },
    reconcileIntervalMs: 200,
    maxChatsOf: options.maxChatsOf ?? (() => options.maxRunners ?? 8),
    harnessPrefix: '',
    publicHubEndpoint: options.publicHubEndpoint ?? null,
    serverLock: options.serverLock ?? new KeyedMutex(),
    blocked: options.blocked ?? (() => null),
    configDir: null,
    serverRepo,
    projectServerRepo: new SqliteProjectServerRepository(db),
    transportFactory: new TransportFactory('http://localhost:0', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), null as never),
    worktreeServiceFactory: new WorktreeServiceFactory(),
    resourceGuard: { check: async () => { await options.duringStartCheck?.(); return { ok: true, skipped: null }; } } as unknown as ResourceGuard,
    transcriptSourceProvider: {
      forServer: () => [fakeTranscripts(fixture)],
      forConversation: (_server: unknown, _agent: string, configDir: string | null) => {
        const files = fakeTranscripts(fixture);
        return {
          ...files,
          sessionExists: async (id: string) => {
            options.lookingIn?.(configDir);
            return files.sessionExists(id);
          },
        };
      },
    } as unknown as TranscriptSourceProvider,
    windows: new SqliteWindowRepository(db),
    hasPendingQuestion: () => false,
    appControlBlocksMisao: options.appControlBlocksMisao ?? (async () => false),
    cliStarts: options.cliStarts?.(db) ?? { settle: async () => true },
    threads: new ThreadConversations(db),
    assertProjectOpen: options.assertProjectOpen ?? (() => {}),
    folders: options.folders ?? { isBeingRemoved: () => false },
    threadChanged: options.threadChanged ?? (() => {}),
    composeReferences: options.composeReferences ?? ((text) => ({ text })),
    answerContinued: options.answerContinued ?? (() => {}),
    notify: () => {},
    tools: options.tools?.(db) ?? NO_TOOLS,
    claudeEnv: options.claudeEnv ?? (() => ({})),
    waiting: options.waiting ?? (() => {}),
    warn: options.warn ?? (() => {}),
  };
}

export interface Harness {
  db: ReturnType<typeof openDatabase>;
  sessions: Sessions;
  serverRepo: SqliteServerRepository;
  transportFactory: TransportFactory;
  close(): void;
}

/** `AZITO_SESSIONS_HOST=agent`: the same tests with the fixture's server reached as an agent server (sessionsOnAgent tests). */
export const ON_AGENT = process.env.AZITO_SESSIONS_HOST === 'agent';
const agents = new Map<string, TestAgent>();

/** The network between the hub and the fixture's agent (agent mode only). */
export const networkOf = (fixture: Fixture) => agents.get(fixture.root)!.network;
export const testAgentOf = (fixture: Fixture): TestAgent => agents.get(fixture.root)!;

export async function startHarness(fixture: Fixture, options: HarnessOptions = {}): Promise<Harness> {
  if (ON_AGENT) {
    const command = runnerCommandOf(options.crashableRunner ?? false);
    const agent = agents.get(fixture.root);
    if (agent) agent.runnerCommand = command;
    else agents.set(fixture.root, await startTestAgent(fixture, command));
  }
  const db = openDb(fixture);
  const deps = sessionsDeps(fixture, db, options);
  const sessions = createSessions(deps);
  if (options.recover !== false) await sessions.recover();
  return {
    db,
    sessions,
    serverRepo: deps.serverRepo as SqliteServerRepository,
    transportFactory: deps.transportFactory,
    close: () => {
      void sessions.stop();
      db.close();
    },
  };
}

/** A trusted conversation in the fixture's project. */
export async function newConversation(sessions: Sessions, fixture: Fixture): Promise<number> {
  await sessions.service.trust(1, 'local', fixture.project);
  const session = await sessions.service.create({ projectId: 1, serverName: 'local', cwd: null, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions' });
  return session.id;
}

/** How many times the fake claude was handed the message with this ID. */
export function deliveries(fixture: Fixture, id: string): number {
  return fakeLog(fixture).filter((entry) => entry.user === id).length;
}

export function fakeLog(fixture: Fixture): Array<Record<string, unknown>> {
  if (!fs.existsSync(fixture.fakeLog)) return [];
  // A last line with no newline yet is still being written: what follows the last one is left out.
  return fs.readFileSync(fixture.fakeLog, 'utf8').split('\n').slice(0, -1).filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** `what` as a function is asked at the timeout only: it can say how things stood then. */
export async function until(condition: () => boolean, what: string | (() => string), timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${typeof what === 'string' ? what : what()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The claudes started so far that are still processes. */
export function liveClaudes(fixture: Fixture): number[] {
  return fakeLog(fixture).filter((entry) => entry.start).map((entry) => Number(entry.pid)).filter(isAlive);
}

/** Ends the runner, then its claude, which may already have ended with it: it reads the runner's pipe. */
export function killRunnerAndClaude({ pid, claudePid }: { pid: number; claudePid: number }): void {
  process.kill(pid, 'SIGKILL');
  try {
    process.kill(claudePid, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The fake claudes of this fixture that run now, with their command lines. A pid alone does not tell on Windows, where the
 * number of a process that has ended is soon given to another one.
 */
export async function runningClaudes(fixture: Fixture): Promise<Array<{ pid: number; commandLine: string }>> {
  const processes = await listProcesses();
  return processes.filter(({ commandLine }) => isUnder(fixture.root, commandLine) && commandLine.includes(path.basename(fixture.fakeClaude)));
}

const listProcesses = () => listProcessesWith(process.platform, (spec) => runCommandSpec(spec, runHostOf(resolveCurrentHostEnv())));
/** Every process a test starts names a file under its folder (whose name is its own) on its command line. */
const isUnder = (root: string, commandLine: string): boolean => commandLine.includes(path.basename(root));

/** The process record a runner wrote. */
export function runnerRecord(fixture: Fixture, session: number, instance = 1): { pid: number; claudePid: number } {
  const file = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1', `runner-${instance}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as { pid: number; claudePid: number };
}

/** Ends the runners and claudes this fixture started (each wrote its own pid), waits for them, then removes the folders. */
export async function destroyFixture(fixture: Fixture): Promise<void> {
  agents.get(fixture.root)?.network.close();
  await agents.get(fixture.root)?.app.close();
  agents.delete(fixture.root);
  const pids = fakeLog(fixture).flatMap((entry) => (entry.start ? [Number(entry.pid)] : entry.orphanChild ? [Number(entry.orphanChild)] : []));
  const sessionsRoot = path.join(fixture.dataDir, 'sessions');
  for (const entry of fs.existsSync(sessionsRoot) ? fs.readdirSync(sessionsRoot, { recursive: true, encoding: 'utf8' }) : []) {
    if (/runner-\d+\.json$/.test(entry)) pids.push((JSON.parse(fs.readFileSync(path.join(sessionsRoot, entry), 'utf8')) as { pid: number }).pid);
  }
  await endOwnProcesses(fixture.root, pids);
  await removeTestFolder(fixture.root);
}

const REMOVE_TRIES = 40;
const REMOVE_WAIT_MS = 250;

/**
 * Removes the folder of a test. Windows keeps a folder a process is in: one that was just ended lets go a moment later, and
 * one that was still being started when the records were read wrote none, so it is found by its command line and ended.
 */
async function removeTestFolder(root: string): Promise<void> {
  const naming = async () => (await listProcesses()).filter(({ pid, commandLine }) => pid !== process.pid && !!commandLine && isUnder(root, commandLine));
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
      return;
    } catch (err) {
      if (attempt >= REMOVE_TRIES) {
        const holding = (await naming()).map(({ pid, commandLine }) => `${pid} ${commandLine}`);
        throw new Error(`${root} could not be removed: ${err instanceof Error ? err.message : String(err)}\nprocesses that name it:\n${holding.join('\n') || '(none)'}`);
      }
      if (attempt % 8 === 0) await endOwnProcesses(root, (await naming()).map(({ pid }) => pid));
      await new Promise((resolve) => setTimeout(resolve, REMOVE_WAIT_MS));
    }
  }
}

const ENDED_WAIT_MS = 10_000;

/**
 * Kills those of the recorded pids that are still processes of the test folder `root`, and waits for them. A number alone
 * does not say so: it may be another test's process by now. What cannot be told is left alone, with a warning.
 */
export async function endOwnProcesses(root: string, recorded: number[]): Promise<void> {
  const pids = recorded.filter(isAlive);
  if (pids.length === 0) return;
  let processes: Awaited<ReturnType<typeof listProcesses>>;
  try {
    processes = await listProcesses();
  } catch (err) {
    console.warn(`[test] processes ${pids.join(', ')} of ${root} are left: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const killed: number[] = [];
  for (const { pid, commandLine } of processes.filter((p) => pids.includes(p.pid))) {
    if (!commandLine) console.warn(`[test] process ${pid} is left: whether it is of ${root} cannot be told`);
    if (!isUnder(root, commandLine)) continue;
    try {
      process.kill(pid, 'SIGKILL');
      killed.push(pid);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') console.warn(`[test] process ${pid} could not be killed: ${String(err)}`);
    }
  }
  const deadline = Date.now() + ENDED_WAIT_MS;
  while (killed.some(isAlive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  const left = killed.filter(isAlive);
  if (left.length > 0) console.warn(`[test] processes ${left.join(', ')} of ${root} were killed and are still there`);
}
