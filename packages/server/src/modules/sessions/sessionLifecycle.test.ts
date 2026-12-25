// What is running is a process, not a connection: one conversation never has two claudes, background work and turns the
// agent starts by itself count as working, and a conversation that changes its ID is followed.
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFixture, destroyFixture, fakeLog, isAlive, liveClaudes, newConversation, runnerRecord, startHarness, until,
  type Fixture, type Harness, type HarnessOptions,
} from './testing/sessionHarness';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let session: number;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
  session = await newConversation(hub.sessions, fixture);
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const detail = (id = session) => service().detail(id);
const turns = () => detail().turns;
const activity = () => detail().session.activity;
const send = async (text: string, id = session) => (await service().send(id, { id: randomUUID(), text })).turn;
const finished = () => until(() => !['accepted', 'running'].includes(turns().at(-1)!.state), `the turn (${turns().at(-1)?.state})`);
const starts = () => fakeLog(fixture).filter((entry) => entry.start);
const file = (name: string) => path.join(fixture.root, name);
const touch = (name: string) => fs.writeFileSync(file(name), '');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function restartWith(options: HarnessOptions): Promise<void> {
  hub.close();
  hub = await startHarness(fixture, options);
}

/** A conversation whose runner was killed while claude works: claude lives on, nothing connects to it. */
async function orphanClaude(): Promise<number> {
  await send(`hold:${file('release')}`);
  await until(() => turns()[0].state === 'running', 'the work');
  const { pid, claudePid } = runnerRecord(fixture, session);
  process.kill(pid, 'SIGKILL');
  await until(() => !isAlive(pid), 'the runner to die');
  return claudePid;
}

describe('a claude that outlives its runner', () => {
  it('is not joined by a second one: a message is refused before it is written down', async () => {
    const claude = await orphanClaude();
    await expect(send('next')).rejects.toMatchObject({ code: 'runner_unreachable' });
    expect(turns()).toHaveLength(1);
    expect(starts()).toHaveLength(1);
    expect(isAlive(claude)).toBe(true);
  });

  it('keeps the conversation from being archived, and can be stopped', async () => {
    const claude = await orphanClaude();
    await expect(service().archive(session)).rejects.toMatchObject({ code: expect.stringMatching(/^(busy|runner_still_running)$/) });
    expect(fs.existsSync(path.join(fixture.dataDir, 'sessions', `g2-${session}`))).toBe(true);
    await expect(service().interrupt(session)).resolves.toEqual({ interrupted: true });
    await until(() => !isAlive(claude), 'claude to end');
    await until(() => turns()[0].state === 'broken', 'the turn');
  });
});

describe('a runner that is starting late', () => {
  it('does not start a claude while another runner holds the conversation', async () => {
    await send(`hold:${file('release')}`);
    const dir = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1');
    const spec = {
      protocol: 1, sessionId: session, dbGeneration: 2, sessionGeneration: 1, instance: 2, endpoint: path.join(fixture.root, 's.sock'),
      cwd: fixture.project, command: [process.execPath, fixture.fakeClaude], args: ['--session-id', randomUUID()], env: {},
      launchSignature: '', idleMs: 1000, hublessMs: 1000, maxOutputBytes: 1000, windowsTask: null,
    };
    fs.writeFileSync(path.join(dir, 'spec-2.json'), JSON.stringify(spec));
    fs.writeFileSync(path.join(dir, 'instance'), '2');
    const runner = spawn(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.resolve(__dirname, '../../runner/main.ts'), path.join(dir, 'spec-2.json')], { stdio: 'ignore' });
    const code = await new Promise((resolve) => runner.on('exit', resolve));
    expect(code).not.toBeNull();
    expect(starts()).toHaveLength(1);
    touch('release');
  });
});

describe('claude ending while its child holds the output', () => {
  it('is noticed, and the turn is broken', async () => {
    await send('orphan').catch(() => undefined);
    await until(() => !['accepted', 'running'].includes(turns()[0].state), 'the turn', 20_000);
    expect(['broken', 'failed']).toContain(turns()[0].state);
    await until(() => !isAlive(runnerRecord(fixture, session).pid), 'the runner to end');
  });
});

describe('how many run at once', () => {
  it('holds when two start at the same time', async () => {
    await restartWith({ maxRunners: 1 });
    const other = await newConversation(hub.sessions, fixture);
    const results = await Promise.allSettled([send(`hold:${file('release')}`), send(`hold:${file('release')}`, other)]);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['too_many_conversations']);
    expect(liveClaudes(fixture)).toHaveLength(1);
    touch('release');
  });
});

describe('the order of what is sent', () => {
  it('sends what was accepted before the restart ahead of a new message', async () => {
    hub.close();
    hub = await startHarness(fixture, { recover: false });
    const first = randomUUID();
    hub.db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, body, body_hash, state) VALUES (?, ?, 1, 'user', 'first', 'x', 'recorded')").run(first, session);
    hub.db.prepare("INSERT INTO session_turns (session_id, command_id, state) VALUES (?, ?, 'accepted')").run(session, first);
    await send('second');
    await finished();
    await until(() => fakeLog(fixture).filter((e) => e.user).length === 2, 'both');
    expect(fakeLog(fixture).filter((e) => e.user).map((e) => e.text)).toEqual(['first', 'second']);
  });

  it('decides about an interrupt that was written down and never sent, and does not stop a later message with it', async () => {
    await send('one');
    await finished();
    const interrupt = randomUUID();
    hub.db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, state, target_command_id, runner_instance) VALUES (?, ?, 1, 'interrupt', 'recorded', ?, 1)")
      .run(interrupt, session, turns()[0].commandId);
    await restartWith({});
    await send('two');
    await finished();
    expect(hub.db.prepare('SELECT state FROM session_commands WHERE id = ?').get(interrupt)).toEqual({ state: 'expired' });
    expect(turns().at(-1)!.state).toBe('completed');
    expect(fakeLog(fixture).filter((e) => e.interrupt)).toEqual([]);
  });
});

describe('work that goes on after a turn', () => {
  it('keeps the process while a background task runs, shows it, and lets it be stopped', async () => {
    await restartWith({ timing: { idleMs: 300 } });
    await send(`bg:${file('never')}`);
    await finished();
    await pause(1200);
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(detail().session).toMatchObject({ activity: 'background', background: [{ id: 'bg1', description: 'task bg1' }] });
    await expect(service().archive(session)).rejects.toMatchObject({ code: 'background_running' });
    await expect(service().stopBackground(session, 'bg1')).resolves.toEqual({ stopped: true });
    await until(() => activity() === 'idle', 'idle');
    await until(() => liveClaudes(fixture).length === 0, 'the idle runner to end');
  });

  it('counts a turn the agent starts by itself as running, and stops it', async () => {
    await restartWith({ timing: { idleMs: 300 } });
    await send(`bg:${file('release')}`);
    await finished();
    touch('release');
    await until(() => activity() === 'running', `running (${activity()})`);
    await pause(1200);
    expect(liveClaudes(fixture)).toHaveLength(1);
    await expect(service().interrupt(session)).resolves.toEqual({ interrupted: true });
    await until(() => activity() === 'idle', 'idle');
  });

  it('is ended when no hub has been there for long, and says so on the last turn', async () => {
    await restartWith({ timing: { hublessMs: 300 } });
    await send(`bg:${file('never')}`);
    await finished();
    hub.close();
    await until(() => liveClaudes(fixture).length === 0, 'claude to end');
    hub = await startHarness(fixture);
    await until(() => turns()[0].notices.length > 0, 'the notice');
    expect(turns()[0].notices).toMatchObject([{ kind: 'background_ended', tasks: ['task bg1'] }]);
  });
});

describe('a conversation that changes its ID', () => {
  it('is followed: the old ID is kept, the turn says so, and the next start resumes the new one', async () => {
    await send('one');
    await finished();
    const before = detail().session.harnessSessionId;
    await send('/clear');
    await finished();
    const after = detail().session.harnessSessionId;
    expect(after).not.toBe(before);
    expect(detail().conversations).toMatchObject([{ harnessSessionId: before }]);
    expect(turns().at(-1)!.notices).toMatchObject([{ kind: 'conversation_reset', previousSessionId: before }]);
    await service().update(session, { model: 'sonnet' });
    await send('two');
    await finished();
    expect(starts().at(-1)!.start).toEqual(expect.arrayContaining(['--resume', after]));
    expect(detail().session.harnessSessionId).toBe(after);
  });
});

describe('a project folder inside a repository', () => {
  it('does not open the folders around it, and opens the same folder in a worktree', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', fixture.project, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
    fs.mkdirSync(path.join(fixture.project, 'app'));
    fs.mkdirSync(path.join(fixture.project, 'other'));
    fs.writeFileSync(path.join(fixture.project, 'app', 'a'), '');
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'x');
    git('worktree', 'add', '-q', file('wt'));
    hub.db.prepare('UPDATE project_servers SET working_directory = ?').run(path.join(fixture.project, 'app'));
    await service().trust(1, 'local', path.join(fixture.project, 'app'));
    const create = (cwd: string) => service().create({ projectId: 1, serverName: 'local', cwd, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions' });
    for (const cwd of [fixture.project, path.join(fixture.project, 'other'), file('wt')]) {
      await expect(create(cwd), cwd).rejects.toMatchObject({ code: 'outside_project' });
    }
    await expect(create(path.join(file('wt'), 'app'))).resolves.toMatchObject({ cwd: path.join(file('wt'), 'app') });
  });
});

describe('messages taken together', () => {
  it('count the usage of their one result once', async () => {
    await send(`hold:${file('release')}`);
    await until(() => turns()[0].state === 'running', 'the work');
    await send('and this');
    touch('release');
    await until(() => turns().every((t) => t.state === 'completed'), 'both');
    expect(turns().filter((t) => t.usage !== null)).toHaveLength(1);
  });
});

describe('the start of a runner', () => {
  it.runIf(process.platform === 'linux')('gives the runner none of the hub\'s secrets', async () => {
    const before = { ...process.env };
    Object.assign(process.env, { AZITO_UI_TOKEN: 'x', AZITO_WEBHOOK_TOKEN: 'x', CLAUDECODE: '1' });
    try {
      await send(`hold:${file('release')}`);
    } finally {
      process.env = before;
    }
    const environ = fs.readFileSync(`/proc/${runnerRecord(fixture, session).pid}/environ`, 'utf8').split('\0');
    expect(environ.filter((entry) => /^(AZITO_|CLAUDE)/.test(entry))).toEqual([]);
    touch('release');
  });
});
