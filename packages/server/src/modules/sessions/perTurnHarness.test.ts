// A real runner drives the test harness (a process per message) through the runner's and the hub's common parts, which
// know nothing of it. Also what a runner does with a harness it does not have, and with a spec that names none.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import type { OutputRecord, RunnerCommand, RunnerSpec } from '../../shared/sessionRunner/protocol';
import { harnessReader } from '../../shared/sessionRunner/harness/harnessReaders';
import { PER_TURN_HARNESS, perTurnReader } from '../../runner/testing/perTurnHarness';
import { applyRunnerRecord, type RecordStores } from './applyRunnerRecord';
import { LocalRunnerHost } from './host/LocalRunnerHost';
import { claudeHostHarness, claudeProcesses } from './host/harness/claudeHostHarness';
import type { RunnerLink, Welcome } from './host/RunnerLink';
import { SessionRequests } from './requests/SessionRequests';
import { SqliteRequestRepository } from './requests/SqliteRequestRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';
import { endOwnProcesses, isAlive, until } from './testing/sessionHarness';

const tsx = pathToFileURL(require.resolve('tsx')).href;
const RUNNER = path.resolve(__dirname, '../../runner');
const REF = { sessionId: 1, sessionGeneration: 1 };
const IDLE_MS = 2000;
vi.setConfig({ testTimeout: 90_000 });

let root: string;
let db: SqliteDatabase;
let stores: RecordStores;
let link: RunnerLink | null = null;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-per-turn-')));
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  const sessions = new SqliteSessionRepository(db);
  sessions.create({
    projectId: 1, serverName: 'local', taskId: null, harness: PER_TURN_HARNESS, harnessSessionId: 'h', cwd: root, configDir: null,
    model: null, effort: null, permissionMode: 'bypassPermissions',
  });
  stores = {
    sessions, turns: new SqliteTurnRepository(db),
    requests: new SessionRequests(new SqliteRequestRepository(db), () => PER_TURN_HARNESS),
    readerOf: (harness) => (harness === PER_TURN_HARNESS ? perTurnReader : harnessReader(harness)),
  };
});

/** Ends only what this test started: each wrote its own process ID. */
afterEach(async () => {
  // Closed, not only asked to end: the last record of this runner would be taken for one of the next test's.
  link?.close();
  link = null;
  const pids = [...agentLog().map((entry) => entry.pid)];
  const record = runnerRecord();
  if (record?.pid) pids.push(record.pid);
  await endOwnProcesses(root, pids);
  db.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const runnerDirectory = (): string => path.join(root, 'sessions', 'g2-1', '1');
/** The stand-in program, with the test's folder on its command line: its processes are told apart by it. */
const perTurnAgent = (): string[] => [process.execPath, path.join(RUNNER, 'testing/perTurnAgent.js'), root];
const agentLog = (): { pid: number; id: string; text: string }[] => {
  const file = path.join(root, 'agent.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as never) : [];
};
function runnerRecord(): { pid: number | null; claudePid: number | null; descendants?: { pid: number }[] } | null {
  const file = path.join(runnerDirectory(), 'runner-1.json');
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as ReturnType<typeof runnerRecord>) : null;
}

/** `name` undefined: a spec as a hub from before the harness was named wrote it. */
function host(name: string | undefined, command: string[], entry: string): LocalRunnerHost {
  const env = resolveCurrentHostEnv();
  return new LocalRunnerHost({
    root: path.join(root, 'sessions'),
    dbGeneration: 2,
    platform: env.platform,
    uid: process.getuid?.() ?? 0,
    env: process.env,
    guard: createSecretFileGuard(env.platform, process.env),
    runnerCommand: [process.execPath, '--import', tsx, path.join(RUNNER, entry)],
    hostHarnessOf: () => ({ ...claudeHostHarness(command), name: name as string }),
    harnessesOf: () => [claudeProcesses],
    listProcesses: async () => [],
    conversationIds: () => [],
    inspect: async () => new Map(),
    timing: { idleMs: IDLE_MS, hublessMs: 60_000, hublessWorkMs: 60_000, maxOutputBytes: 1024 * 1024 },
  });
}

function launch(runners: LocalRunnerHost, args: string[] = [], env: Record<string, string> = {}): Promise<void> {
  return runners.launch({
    ref: REF, instance: 1, cwd: root, args, configDir: null, launchSignature: 'test', env, outputFrom: 0, schedulesUnknown: false, mcp: null,
    toolsUnavailable: () => {},
  });
}

interface Connected {
  welcome: Welcome;
  records: OutputRecord[];
  partials: unknown[];
  closed(): boolean;
}

async function connect(runners: LocalRunnerHost): Promise<Connected> {
  const records: OutputRecord[] = [];
  const partials: unknown[] = [];
  let closed = false;
  const handlers = {
    onRecord: (record: OutputRecord) => {
      records.push(record);
      applyRunnerRecord(stores, stores.sessions.find(1)!, record);
    },
    onPartial: (data: unknown) => partials.push(data),
    onSettings: () => {},
    onWork: () => {},
    onClose: () => { closed = true; },
  };
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const connected = await runners.connect(REF, 1, 0, handlers);
      link = connected.link;
      return { welcome: connected.welcome, records, partials, closed: () => closed };
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

/** Records the message as the hub does, and sends it. */
function send(command: RunnerCommand) {
  if (command.kind !== 'stop_task' && !stores.turns.command(command.id)) {
    stores.turns.record({
      id: command.id, sessionId: 1, generation: 1, kind: command.kind, body: command.kind === 'user' ? command.text : null,
      targetCommandId: command.kind === 'interrupt' ? command.target : null,
    });
  }
  return link!.command(command);
}

const say = async (text: string): Promise<string> => {
  const id = randomUUID();
  expect(await send({ id, kind: 'user', text })).toMatchObject({ outcome: 'delivered' });
  return id;
};
const stateOf = (id: string) => stores.turns.turnOfCommand(id)?.state;
const ends = (records: OutputRecord[], id: string) => records.filter((r) => r.data.t === 'done' && r.data.id === id);

describe('a harness that is a process per message', () => {
  it('takes a message, replies, takes the next one and can be interrupted', async () => {
    const runners = host(PER_TURN_HARNESS, perTurnAgent(), 'testing/perTurnRunner.ts');
    await launch(runners, [], { PER_TURN_LOG: path.join(root, 'agent.log') });
    const connected = await connect(runners);
    expect(connected.welcome.features).toEqual([]);

    const first = await say('hello');
    await until(() => stateOf(first) === 'completed', 'the first turn');
    expect(stores.sessions.find(1)!.lastResult).toEqual({ end: 'completed', reason: null, reply: 're: hello' });
    expect(connected.partials).toHaveLength(1);
    const [{ pid: firstProcess }] = agentLog();
    expect(runnerRecord()!.claudePid).toBe(firstProcess);

    // Between turns there is no process, and that is no end.
    await until(() => !isAlive(firstProcess), 'the process of the turn to end');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(connected.closed()).toBe(false);
    expect(connected.records.some((r) => r.data.type === 'claude_exit')).toBe(false);

    // The same ID again is answered, and not handed over again.
    expect(await send({ id: first, kind: 'user', text: 'hello' })).toMatchObject({ outcome: 'delivered' });

    const second = await say('hold');
    await until(() => stateOf(second) === 'running' && agentLog().length === 2, 'the second turn');
    const secondProcess = agentLog()[1].pid;
    expect(runnerRecord()!.claudePid).toBe(secondProcess);
    expect(await send({ id: randomUUID(), kind: 'interrupt', target: second })).toMatchObject({ outcome: 'delivered' });
    await until(() => stateOf(second) === 'interrupted', 'the interrupt');
    await until(() => !isAlive(secondProcess), 'the interrupted process to end');
    expect(ends(connected.records, second)).toHaveLength(1);
    expect(agentLog().map((entry) => entry.id)).toEqual([first, second]);

    // Idle, it ends by the same rule as any harness.
    await until(() => connected.closed(), 'the idle runner to end', IDLE_MS + 30_000);
    expect(connected.records.at(-1)).toMatchObject({ source: 'runner', data: { type: 'claude_exit' } });
  });

  it('ends a turn once, whether its end or the exit of its process comes first', async () => {
    const runners = host(PER_TURN_HARNESS, perTurnAgent(), 'testing/perTurnRunner.ts');
    await launch(runners, [], { PER_TURN_LOG: path.join(root, 'agent.log') });
    const connected = await connect(runners);
    const late = await say('exit-first');
    await until(() => stateOf(late) === 'completed', 'the turn whose process went first');
    const died = await say('die');
    await until(() => stateOf(died) === 'failed', 'the turn whose process said nothing');
    expect(ends(connected.records, late)).toHaveLength(1);
    expect(ends(connected.records, died)).toHaveLength(1);
  });
});

describe('messages sent one after another to a process per message', () => {
  const agent = () => host(PER_TURN_HARNESS, perTurnAgent(), 'testing/perTurnRunner.ts');

  it('take their turns in order, and an interrupt ends the one it names', async () => {
    const runners = agent();
    await launch(runners, [], { PER_TURN_LOG: path.join(root, 'agent.log') });
    const connected = await connect(runners);
    const first = await say('hold');
    const second = await say('hold');
    const third = await say('third');
    const fourth = await say('fourth');
    // The program notes the message before it says it began: its process alone does not tell that the turn is running.
    await until(() => agentLog().length === 1 && stateOf(first) === 'running', 'the first turn to run');

    // One that waits: it never gets a process.
    expect(await send({ id: randomUUID(), kind: 'interrupt', target: third })).toMatchObject({ outcome: 'delivered' });
    await until(() => stateOf(third) === 'interrupted', 'the waiting message to be taken back');
    expect(stateOf(first)).toBe('running');

    expect(await send({ id: randomUUID(), kind: 'interrupt', target: first })).toMatchObject({ outcome: 'delivered' });
    await until(() => stateOf(first) === 'interrupted' && agentLog().length === 2, 'the next one to start');
    await until(() => !isAlive(agentLog()[0].pid), 'the process of the first to end');
    expect(isAlive(agentLog()[1].pid)).toBe(true);

    expect(await send({ id: randomUUID(), kind: 'interrupt', target: second })).toMatchObject({ outcome: 'delivered' });
    await until(() => stateOf(fourth) === 'completed', 'the last one');
    expect(stateOf(second)).toBe('interrupted');
    expect(agentLog().map((entry) => entry.id)).toEqual([first, second, fourth]);
    for (const id of [first, second, third, fourth]) expect(ends(connected.records, id)).toHaveLength(1);
  });

  it('keep the processes before on record, where one of them is still there', async () => {
    const runners = agent();
    await launch(runners, [], { PER_TURN_LOG: path.join(root, 'agent.log') });
    await connect(runners);
    const first = await say('linger');
    await until(() => stateOf(first) === 'completed', 'the first turn');
    const second = await say('hello');
    await until(() => stateOf(second) === 'completed', 'the second turn');
    const [{ pid: left }, { pid: current }] = agentLog();
    expect(isAlive(left)).toBe(true);
    expect(runnerRecord()!.claudePid).toBe(current);
    expect(runnerRecord()!.descendants?.map((each) => each.pid)).toEqual([left]);
  });
});

describe('the harness a spec names', () => {
  it('starts nothing for one the runner does not have, and leaves the reason', async () => {
    const runners = host('nope', perTurnAgent(), 'main.ts');
    await launch(runners, [], { PER_TURN_LOG: path.join(root, 'agent.log') });
    await until(() => fs.existsSync(path.join(runnerDirectory(), 'runner.log')) && runnerRecord()?.pid != null, 'the runner to give up');
    await until(() => !isAlive(runnerRecord()!.pid!), 'the runner to end');
    expect(fs.readFileSync(path.join(runnerDirectory(), 'runner.log'), 'utf8')).toContain('cannot run the harness "nope"');
    expect(runnerRecord()!.claudePid).toBeNull();
    expect(fs.existsSync(path.join(runnerDirectory(), 'spec-1.json'))).toBe(false);
    expect(agentLog()).toEqual([]);
  });

  it('is Claude Code when it names none, as a hub from before wrote it', async () => {
    const claude = path.join(root, 'claude.js');
    fs.writeFileSync(claude, [
      `process.env.FAKE_CLAUDE_LOG = ${JSON.stringify(path.join(root, 'agent.log'))};`,
      `process.env.FAKE_CLAUDE_STORE = ${JSON.stringify(root)};`,
      `require(${JSON.stringify(path.join(RUNNER, 'testing/fakeClaude.js'))});`,
    ].join('\n'));
    db.prepare("UPDATE sessions SET harness = 'claude' WHERE id = 1").run();
    const runners = host(undefined, [process.execPath, claude], 'main.ts');
    const launched = launch(runners, ['--session-id', 'h']);
    // `launch` writes the spec before it first yields, so before the runner that removes it is started.
    const spec = JSON.parse(fs.readFileSync(path.join(runnerDirectory(), 'spec-1.json'), 'utf8')) as RunnerSpec;
    await launched;
    expect(spec).not.toHaveProperty('harness');
    const connected = await connect(runners);
    expect(connected.welcome.features).toEqual(['title', 'permission_mode', 'schedules_unknown']);
    const id = await say('hi');
    await until(() => stateOf(id) === 'completed', 'the turn');
  });
});
