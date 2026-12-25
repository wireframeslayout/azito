// A hub's conversation part on a throwaway database, with real runner processes and a fake `claude`. Used in-process by
// the tests and by `hubRole.ts`, a process of its own that the fault tests kill.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { openDatabase } from '../../../shared/db/Database';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import { TransportFactory } from '../../servers/transport/TransportFactory';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import type { ResourceGuard } from '../../servers/resources/ResourceGuard';
import type { TranscriptSourceProvider } from '../../transcripts/sources/TranscriptSourceProvider';
import { createSessions, type Sessions, type SessionsDeps } from '../createSessions';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { ConversationTools } from '../ConversationTools';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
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
  timing?: Partial<RunnerTiming>;
  /** Start runners that end themselves at the point named in the fixture's `crash-runner` file. */
  crashableRunner?: boolean;
  maxRunners?: number;
  /** False: the hub has started and has not picked anything up yet. */
  recover?: boolean;
  /** Told of each request that starts waiting for the user. */
  waiting?: (event: SessionWaiting) => void;
  /** The hub as a systemd service; not set: not in one (the tests never depend on where they run). */
  cgroup?: CgroupProbe;
  /** Runs while a start is checking the machine's resources. */
  duringStartCheck?: () => void;
  mutex?: KeyedMutex;
  tools?: (db: ReturnType<typeof openDatabase>) => ConversationTools;
  secretFileGuard?: SecretFileGuard;
  terminal?: (db: ReturnType<typeof openDatabase>) => ISessionTerminal;
  /** What holds runs back (an upgrade not confirmed yet). */
  blocked?: () => BlockedReason | null;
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
const NO_TERMINAL: ISessionTerminal = { open: unused, locate: unused, exists: unused, find: unused, end: unused, close: unused };

export function sessionsDeps(fixture: Fixture, db: ReturnType<typeof openDatabase>, options: HarnessOptions = {}): SessionsDeps {
  // A home of its own, where Claude Code has been run before: nothing here depends on this machine's ~/.claude.
  const hostEnv = { ...resolveCurrentHostEnv(), homeDir: fixture.root };
  const serverRepo = new SqliteServerRepository(db, null);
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
    terminal: options.terminal?.(db) ?? NO_TERMINAL,
    timing: { idleMs: 60_000, hublessMs: 60_000, maxOutputBytes: 1024 * 1024, ...options.timing },
    reconcileIntervalMs: 200,
    maxRunners: options.maxRunners ?? 8,
    blocked: options.blocked ?? (() => null),
    configDir: null,
    serverRepo,
    projectServerRepo: new SqliteProjectServerRepository(db),
    transportFactory: new TransportFactory('http://localhost:0', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), null as never),
    worktreeServiceFactory: new WorktreeServiceFactory(),
    resourceGuard: { check: async () => { options.duringStartCheck?.(); return { ok: true, skipped: null }; } } as unknown as ResourceGuard,
    transcriptSourceProvider: {
      forServer: () => [{ agentType: 'claude', sessionExists: async (id: string) => fs.existsSync(path.join(fixture.fakeStore, `${id}.jsonl`)) }],
    } as unknown as TranscriptSourceProvider,
    taskBelongsTo: () => false,
    notify: () => {},
    tools: options.tools?.(db) ?? NO_TOOLS,
    waiting: options.waiting ?? (() => {}),
    warn: () => {},
  };
}

export interface Harness {
  db: ReturnType<typeof openDatabase>;
  sessions: Sessions;
  close(): void;
}

export async function startHarness(fixture: Fixture, options: HarnessOptions = {}): Promise<Harness> {
  const db = openDb(fixture);
  const sessions = createSessions(sessionsDeps(fixture, db, options));
  if (options.recover !== false) await sessions.recover();
  return {
    db,
    sessions,
    close: () => {
      sessions.stop();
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
  return fs.readFileSync(fixture.fakeLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

export async function until(condition: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The claudes started so far that are still processes. */
export function liveClaudes(fixture: Fixture): number[] {
  return fakeLog(fixture).filter((entry) => entry.start).map((entry) => Number(entry.pid)).filter(isAlive);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The process record a runner wrote. */
export function runnerRecord(fixture: Fixture, session: number, instance = 1): { pid: number; claudePid: number } {
  const file = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1', `runner-${instance}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as { pid: number; claudePid: number };
}

/** Ends the runners and claudes this fixture started (each wrote its own pid), then removes the folders. */
export async function destroyFixture(fixture: Fixture): Promise<void> {
  const pids = fakeLog(fixture).flatMap((entry) => (entry.start ? [Number(entry.pid)] : entry.orphanChild ? [Number(entry.orphanChild)] : []));
  const sessionsRoot = path.join(fixture.dataDir, 'sessions');
  for (const entry of fs.existsSync(sessionsRoot) ? fs.readdirSync(sessionsRoot, { recursive: true, encoding: 'utf8' }) : []) {
    if (/runner-\d+\.json$/.test(entry)) pids.push((JSON.parse(fs.readFileSync(path.join(sessionsRoot, entry), 'utf8')) as { pid: number }).pid);
  }
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  fs.rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5 });
}
