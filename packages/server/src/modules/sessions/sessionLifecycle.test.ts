// What is running is a process, not a connection: one conversation never has two claudes, background work and turns the
// agent starts by itself count as working, and a conversation that changes its ID is followed.
import type { SqliteServerRepository } from '../servers/SqliteServerRepository';
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunnerLink, RunnerUnreachableError } from './host/RunnerLink';
import { LocalRunnerHost } from './host/LocalRunnerHost';
import { SessionRunners } from './SessionRunners';
import { TRANSCRIPT_SOURCES } from '../transcripts/sources/registry';
import { HostTranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { createSessions } from './createSessions';
import { takeWindowNumber } from '../../shared/db/windowNumber';
import {
  ON_AGENT, createFixture, destroyFixture, fakeLog, isAlive, liveClaudes, newConversation, openDb, runnerRecord, sessionsDeps, startHarness, until,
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
const send = async (text: string, id = session) => (await service().send(id, { id: randomUUID(), text, kind: 'typed' })).turn;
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
  // Through a relay the hub hears of it a moment later.
  if (ON_AGENT) await new Promise((resolve) => setTimeout(resolve, 500));
  return claudePid;
}

// On Linux what is worked out for a process's start moves with the clock; WSL2 steps it under load and after a sleep.
describe.runIf(process.platform === 'linux')('a clock that was corrected since the conversation was started', () => {
  const recordedAs = (change: (record: { claudeStartMs: number; clock: { bootId: string; bootMs: number } }) => void): void => {
    const folder = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1');
    const record = path.join(folder, 'runner-1.json');
    const read = JSON.parse(fs.readFileSync(record, 'utf8')) as { claudeStartMs: number; clock: { bootId: string; bootMs: number } };
    change(read);
    fs.writeFileSync(record, JSON.stringify(read));
  };
  const work = async (): Promise<void> => {
    await send(`bg:${file('never')}`);
    await until(() => turns()[0].state === 'completed', 'the turn');
  };

  it('does not make its own claude a stranger to it: the next message is taken', async () => {
    await work();
    // A minute was added to the clock and taken back.
    recordedAs((record) => { record.claudeStartMs += 60_000; record.clock.bootMs += 60_000; });
    await send('next');
    await finished();
    expect(turns().map((turn) => turn.state)).toEqual(['completed', 'completed']);
    expect(starts()).toHaveLength(1);
  });

  it('is not taken for the same machine running on after a restart of it', async () => {
    await work();
    // Even with the same number and time.
    recordedAs((record) => { record.clock.bootId = 'an earlier one'; });
    await expect(send('next')).rejects.toMatchObject({ code: 'open_elsewhere' });
  });
});

describe('a connection that ends as soon as the runner has answered', () => {
  it('is not taken for a connected runner: the hub connects again and reads what was done meanwhile', async () => {
    await send(`hold:${file('release')}`);
    await until(() => turns()[0].state === 'running', 'the work');
    hub.close();
    // The answer and the end of the connection arrive together: the end is heard of before what waits for the answer goes on.
    type Open = (socket: { destroy(): void }, auth: unknown, handlers: { onClose(): void }, whenOpen: unknown) => Promise<unknown>;
    const links = RunnerLink as unknown as { open: Open };
    const real = links.open.bind(RunnerLink);
    const cut = vi.spyOn(links, 'open').mockImplementationOnce(async (socket, auth, handlers, whenOpen) => {
      let told = false;
      const closed = () => { if (!told) { told = true; handlers.onClose(); } };
      const made = await real(socket, auth, { ...handlers, onClose: closed }, whenOpen);
      closed();
      socket.destroy();
      return made;
    });
    hub = await startHarness(fixture);
    await until(() => cut.mock.calls.length > 0, 'the first connection');
    touch('release');
    await finished();
    expect(turns()[0].state).toBe('completed');
    expect(starts()).toHaveLength(1);
    cut.mockRestore();
  });
});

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
    await expect(service().archive(session, false)).rejects.toMatchObject({ code: expect.stringMatching(/^(busy|runner_still_running)$/) });
    expect(fs.existsSync(path.join(fixture.dataDir, 'sessions', `g2-${session}`))).toBe(true);
    await expect(service().interrupt(session)).resolves.toEqual({ interrupted: true });
    await until(() => !isAlive(claude), 'claude to end');
    await until(() => turns()[0].state === 'broken', 'the turn');
  });
});

describe('a runner killed right after it started claude', () => {
  it('leaves a claude that is found by its conversation, so no second one is started', async () => {
    await restartWith({ crashableRunner: true });
    touch(path.join('store', 'linger'));
    fs.writeFileSync(file('crash-runner'), 'spawned');
    await expect(send('hi')).rejects.toMatchObject({ code: expect.stringMatching(/^(runner_unreachable|start_failed)$/) });
    await until(() => starts().length === 1, 'claude to start');
    const claude = Number(starts()[0].pid);
    expect(isAlive(claude)).toBe(true);
    await expect(send('next')).rejects.toMatchObject({ code: 'runner_unreachable' });
    expect(starts()).toHaveLength(1);
    fs.rmSync(file(path.join('store', 'linger')));
  });
});

describe('a start of the hub', () => {
  it('counts what is already running before it lets anything new start', async () => {
    await send(`hold:${file('release')}`);
    await until(() => turns()[0].state === 'running', 'the work');
    hub.close();
    hub = await startHarness(fixture, { maxRunners: 1, recover: false });
    const other = await newConversation(hub.sessions, fixture);
    await expect(send('hi', other)).rejects.toMatchObject({ code: 'too_many_conversations' });
    expect(liveClaudes(fixture)).toHaveLength(1);
    touch('release');
  });
});

describe('a turn the agent starts by itself', () => {
  it('is not stopped by an interrupt that was meant for an earlier one', async () => {
    await send(`bg:${file('release')}`);
    await finished();
    touch('release');
    await until(() => activity() === 'running', 'the turn of its own');
    hub.db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, state, target_command_id, runner_instance) VALUES (?, ?, 1, 'interrupt', 'recorded', 'self-earlier', 1)")
      .run(randomUUID(), session);
    await restartWith({});
    await pause(300);
    expect(fakeLog(fixture).filter((e) => e.interrupt)).toEqual([]);
    touch('release.done');
    await until(() => activity() === 'idle', 'idle');
  });
});

describe('a conversation whose new ID is taken', () => {
  it('stops and says so, instead of going on under the wrong one', async () => {
    await send('one');
    await finished();
    const taken = '11111111-2222-4333-8444-555555555555';
    fs.writeFileSync(file(path.join('store', 'next-id')), taken);
    hub.db.prepare("INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, number) VALUES (1, 'local', 'claude', ?, ?, 'default', ?)")
      .run(taken, fixture.project, takeWindowNumber(hub.db));
    await send('/clear').catch(() => undefined);
    await until(() => detail().session.problem !== null, 'the problem');
    expect(detail().session.problem).toBe('conversation_conflict');
    await expect(send('two')).rejects.toMatchObject({ code: 'conversation_conflict' });
    await until(() => liveClaudes(fixture).length === 0, 'claude to end');
  });
});

describe('a runner that is starting late', () => {
  it('does not start a claude while another runner holds the conversation', async () => {
    await send(`hold:${file('release')}`);
    const dir = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1');
    const spec = {
      protocol: 1, sessionId: session, dbGeneration: 2, sessionGeneration: 1, instance: 2, endpoint: path.join(fixture.root, 's.sock'),
      cwd: fixture.project, command: [process.execPath, fixture.fakeClaude], args: ['--session-id', randomUUID()], env: {},
      launchSignature: '', idleMs: 1000, hublessMs: 1000, hublessWorkMs: 1000, maxOutputBytes: 1000, outputFrom: 0, windowsTask: null,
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
    // `send` returns once the message is in the pipe, which can be before claude has written that it started.
    await until(() => starts().length === 1, 'claude to start');
    expect(liveClaudes(fixture)).toHaveLength(1);
    touch('release');
  });

  it('counts an ended conversation again when it is resumed after the limit goes from unlimited to a number', async () => {
    let max: number | null = null;
    await restartWith({ timing: { idleMs: 1500 }, maxChatsOf: () => max });
    const second = await newConversation(hub.sessions, fixture);
    const third = await newConversation(hub.sessions, fixture);
    const fourth = await newConversation(hub.sessions, fixture);
    // Three chats run while unlimited and finish; their runners end by themselves.
    await Promise.all([send('one'), send('two', second), send('three', third)]);
    await until(() => detail().turns.at(-1)?.state === 'completed', 'one');
    await until(() => detail(second).turns.at(-1)?.state === 'completed', 'two');
    await until(() => detail(third).turns.at(-1)?.state === 'completed', 'three');
    await until(() => !isAlive(runnerRecord(fixture, session).pid), 'the first runner to end', 20_000);
    await until(() => !isAlive(runnerRecord(fixture, second).pid), 'the second runner to end', 20_000);
    await until(() => !isAlive(runnerRecord(fixture, third).pid), 'the third runner to end', 20_000);
    // A fourth one keeps the single place the limit now allows.
    await send(`hold:${file('release')}`, fourth);
    await until(() => detail(fourth).turns[0].state === 'running', 'the fourth work');
    max = 1;
    // Resuming the ended first conversation does not pass as still holding a place: the fourth already fills the limit.
    await expect(send('again')).rejects.toMatchObject({ code: 'too_many_conversations', details: { limit: 1, serverName: 'local' } });
    expect(starts()).toHaveLength(4);
    touch('release');
  });
});

describe('when no place is free', () => {
  it('ends the idle conversation used longest ago, and refuses only when none can be ended', async () => {
    await restartWith({ maxRunners: 2 });
    const second = await newConversation(hub.sessions, fixture);
    const third = await newConversation(hub.sessions, fixture);
    await send('one');
    await finished();
    await pause(20);
    await send('two', second);
    await until(() => detail(second).turns[0].state === 'completed', 'two');
    const oldest = runnerRecord(fixture, session);
    await send('three', third);
    await until(() => detail(third).turns[0].state === 'completed', 'three');
    expect(isAlive(oldest.claudePid)).toBe(false);
    expect(liveClaudes(fixture)).toHaveLength(2);
    // The one that was ended is resumed, in the place of the one now used longest ago.
    await send('again');
    await finished();
    expect(starts().at(-1)!.start).toContain('--resume');

    await send(`hold:${file('release')}`);
    await send(`bg:${file('never')}`, third);
    await until(() => detail(third).session.activity === 'background', 'background');
    await expect(send('no room', second)).rejects.toMatchObject({ code: 'too_many_conversations' });
    touch('release');
  });
});

describe('while an upgrade is not confirmed', () => {
  it('starts nothing and writes nothing down', async () => {
    await restartWith({ blocked: () => 'upgrade_unconfirmed' });
    await expect(send('hi')).rejects.toMatchObject({ reason: 'upgrade_unconfirmed' });
    expect(turns()).toEqual([]);
    expect(starts()).toEqual([]);
  });
});

describe('a gate that closes while a start is being checked', () => {
  it('stops the start', async () => {
    let closed = false;
    let checks = 0;
    // The second check is the one made right before the launch (the first is made before the message is written down).
    await restartWith({ blocked: () => (closed ? 'rollback_in_progress' : null), duringStartCheck: () => { closed = ++checks === 2; } });
    await expect(send('hi')).rejects.toMatchObject({ reason: 'rollback_in_progress' });
    expect(starts()).toEqual([]);
  });
});

// A rollback does not look at an agent server's runners yet (step 3 of the agent work).
describe.skipIf(ON_AGENT)('going back to an earlier version', () => {
  const work = () => hub.sessions.runningWork.find();

  it('is refused while a conversation works, and ends the idle runners it leaves behind', async () => {
    await send(`hold:${file('release')}`);
    await until(() => turns()[0].state === 'running', 'the work');
    expect(await work()).toEqual([expect.stringMatching(/^chat W-1 ".+" is working: stop it in the chat$/)]);
    // Work that began after the look is not cut off by the stop.
    await expect(hub.sessions.stopRunners()).rejects.toThrow(/did not end/);
    expect(liveClaudes(fixture)).toHaveLength(1);
    touch('release');
    await finished();
    await send(`bg:${file('never')}`);
    await finished();
    expect(await work()).toEqual([expect.stringContaining('background')]);
    await service().stopBackground(session, 'bg1');
    await until(() => activity() === 'idle', 'idle');
    expect(await work()).toEqual([]);
    expect(liveClaudes(fixture)).toHaveLength(1);
    await hub.sessions.stopRunners();
    expect(liveClaudes(fixture)).toEqual([]);
  });
});

// The agent looks at its own service (agent/linger.ts).
describe.skipIf(ON_AGENT)('a hub in a systemd service whose restart would end the runner', () => {
  it('refuses to start, with a reason a user can act on', async () => {
    await restartWith({ cgroup: { cgroup: '0::/system.slice/hosted.service\n', killMode: async () => 'control-group', canScope: async () => false } });
    await expect(send('hi')).rejects.toMatchObject({ code: 'start_failed', message: expect.stringMatching(/KillMode=process/) });
    expect(starts()).toEqual([]);
  });
});

// The configuration folder the hub is given is one of the hub's machine only.
describe.skipIf(ON_AGENT)('a machine where Claude Code has not been run yet', () => {
  it('starts the first conversation, with no configuration folder there', async () => {
    hub.close();
    const db = openDb(fixture);
    const base = sessionsDeps(fixture, db);
    const sources = new HostTranscriptSourceProvider(TRANSCRIPT_SOURCES, base.transportFactory);
    const sessions = createSessions({ ...base, configDir: file('no-such-claude'), transcriptSourceProvider: sources });
    hub = { db, sessions, serverRepo: base.serverRepo as SqliteServerRepository, transportFactory: base.transportFactory, close: () => { void sessions.stop(); db.close(); } };
    const fresh = await newConversation(sessions, fixture);
    await send('hi', fresh);
    await until(() => detail(fresh).turns[0].state === 'completed', 'the turn');
  });
});

describe('a folder registered under another name', () => {
  it('is trusted by the name it was shown under, and by any other name of the same folder', async () => {
    hub.db.prepare('DELETE FROM project_trust WHERE project_id = 1').run();
    fs.symlinkSync(fixture.project, file('alias'));
    hub.db.prepare('UPDATE project_servers SET working_directory = ? WHERE project_id = 1').run(file('alias'));
    await expect(service().trust(1, 'local', file('alias'))).resolves.toBeUndefined();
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

  it('sends nothing past an interrupt whose delivery is not decided', async () => {
    await send(`hold:${file('release')}`);
    await until(() => turns()[0].state === 'running', 'the work');
    const command = RunnerLink.prototype.command;
    const cut = vi.spyOn(RunnerLink.prototype, 'command').mockImplementation(function (this: RunnerLink, sent) {
      return sent.kind === 'interrupt' ? Promise.reject(new RunnerUnreachableError('cut')) : command.call(this, sent);
    });
    await expect(service().interrupt(session)).resolves.toEqual({ interrupted: false });
    await expect(send('after')).rejects.toMatchObject({ code: 'earlier_pending' });
    cut.mockRestore();
    await send('after');
    // Sent is when the runner has it; the fake writes it down a moment later.
    await until(() => fakeLog(fixture).some((e) => e.text === 'after'), 'the message to arrive');
    expect(fakeLog(fixture).map((e) => (e.interrupt ? 'interrupt' : e.text)).filter(Boolean)).toEqual([`hold:${file('release')}`, 'interrupt', 'after']);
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
    await expect(service().archive(session, false)).rejects.toMatchObject({ code: 'background_running' });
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

  it('is ended when no hub has been there for the time work is kept, and says so on the last turn', async () => {
    await restartWith({ timing: { hublessMs: 2000, hublessWorkMs: 3000 } });
    await send(`bg:${file('never')}`);
    await finished();
    const runner = runnerRecord(fixture, session).pid;
    hub.close();
    await until(() => liveClaudes(fixture).length === 0 && !isAlive(runner), 'claude and its runner to end');
    hub = await startHarness(fixture);
    await until(() => turns()[0].notices.length > 0, 'the notice');
    // (On an agent server the turn also says it was started without the hub's tools: the harness names no hub address.)
    expect(turns()[0].notices).toContainEqual(expect.objectContaining({ kind: 'background_ended', tasks: ['task bg1'] }));
  });
});

describe('a conversation with something scheduled', () => {
  const schedules = (id = session) => detail(id).session.schedules;
  const scheduledFile = () => path.join(fixture.dataDir, 'sessions', `g2-${session}`, 'schedules.json');
  const fired = () => fakeLog(fixture).filter((entry) => entry.fired).length;
  const say = async (text: string) => {
    await send(text);
    await finished();
  };

  it('is not ended while idle, and is once the schedule is gone', async () => {
    await restartWith({ timing: { idleMs: 300 } });
    await say('cron:3600000');
    await pause(1200);
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(schedules()).toMatchObject([{ recurring: true, survivesRestart: true, description: 'job 3600000' }]);
    expect(activity()).toBe('idle');
    await say('cron-delete');
    await until(() => liveClaudes(fixture).length === 0, 'the idle runner to end');
  });

  it('counts a one-shot only until it has fired', async () => {
    await restartWith({ timing: { idleMs: 300 } });
    await say('cron-once:1000');
    await until(() => fired() === 1, 'the one-shot to fire');
    await until(() => liveClaudes(fixture).length === 0, 'the idle runner to end');
  });

  // The list is looked at, not the runner's end: a fired one must be gone at once, not after its ten minutes of grace.
  it.each([['a one-shot', 'cron-once:1500', true], ['a wakeup', 'wakeup:1500', true], ['a one-shot of an older claude', 'cron-once:1500', false]])(
    'takes %s off the list as soon as its turn has run',
    async (_name, text, announces) => {
      if (!announces) fs.writeFileSync(path.join(fixture.fakeStore, 'no-wakeup-source'), '');
      await say(text);
      expect(schedules()).toHaveLength(1);
      await until(() => fired() === 1 && schedules().length === 0 && activity() === 'idle', 'the schedule to leave the list', 20_000);
    },
  );

  it('is in a turn of its own while a schedule runs', async () => {
    await say('cron-question:1000');
    await until(() => activity() === 'waiting', 'the question of the scheduled turn');
    await expect(service().interrupt(session)).resolves.toEqual({ interrupted: true });
    await until(() => activity() === 'idle', 'idle');
  });

  it('is started again for changed settings, and still counts what a resume brings back', async () => {
    await restartWith({ timing: { idleMs: 300 } });
    await say('cron:3600000');
    await service().update(session, { model: 'sonnet' });
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(starts()).toHaveLength(1);
    await say('again');
    expect(starts()).toHaveLength(2);
    await pause(1200);
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(schedules()).toHaveLength(1);
  });

  it('is not started again while it has a wakeup, and takes the message as it is', async () => {
    await say('wakeup:2500');
    await service().update(session, { model: 'sonnet' });
    await say('again');
    expect(starts()).toHaveLength(1);
    await until(() => fired() === 1 && schedules().length === 0, 'the wakeup to fire');
    await until(() => activity() === 'idle', 'idle');
    await say('after');
    expect(starts()).toHaveLength(2);
  });

  it('loses what was made before /clear when it is started again, and says so', async () => {
    await say('cron:3600000');
    await say('/clear');
    expect(schedules()).toMatchObject([{ survivesRestart: false }]);
    await say('cron-list');
    expect(schedules()).toMatchObject([{ survivesRestart: false }]);
    process.kill(runnerRecord(fixture, session).claudePid, 'SIGKILL');
    await until(() => liveClaudes(fixture).length === 0 && !isAlive(runnerRecord(fixture, session).pid), 'the runner to end');
    await say('again');
    expect(schedules()).toEqual([]);
    expect(turns().at(-1)!.notices).toContainEqual({ kind: 'schedules_lost', descriptions: ['job 3600000'] });
  });

  it.runIf(!ON_AGENT)('is not taken to have none when its list cannot be read', async () => {
    await restartWith({ timing: { idleMs: 300 } });
    await say('cron:3600000');
    process.kill(runnerRecord(fixture, session).claudePid, 'SIGKILL');
    await until(() => !isAlive(runnerRecord(fixture, session).pid), 'the runner to end');
    fs.writeFileSync(scheduledFile(), 'not json');
    await say('again');
    await pause(1200);
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(turns().at(-1)!.notices).toContainEqual({ kind: 'schedules_unreadable' });
    expect(JSON.parse(fs.readFileSync(scheduledFile(), 'utf8'))).toMatchObject({ unknown: true });
    await say('cron-list');
    expect(schedules()).toHaveLength(1);
  });

  it('keeps going with no hub, and says afterwards what was refused then', async () => {
    await restartWith({ timing: { idleMs: 300, hublessMs: 2000, hublessWorkMs: 60_000 } });
    const announced: unknown[] = [];
    await say('cron-question:3000');
    const runner = runnerRecord(fixture, session).pid;
    hub.close();
    await until(() => fakeLog(fixture).some((entry) => entry.response), 'the refusal');
    hub = await startHarness(fixture, { timing: { idleMs: 300 }, waiting: (event) => announced.push(event) });
    await until(() => turns()[0].notices.some((notice) => notice.kind === 'request_refused'), 'the notice');
    expect(announced).toEqual([]);
    await until(() => !isAlive(runner), 'the runner to end once nothing is scheduled');
  });

  it('is ended when no hub has been there for the time work is kept', async () => {
    await restartWith({ timing: { hublessMs: 2000, hublessWorkMs: 5000 } });
    await say('cron:3600000');
    const runner = runnerRecord(fixture, session).pid;
    hub.close();
    await pause(3000);
    expect(isAlive(runner)).toBe(true);
    await until(() => liveClaudes(fixture).length === 0 && !isAlive(runner), 'claude and its runner to end');
    hub = await startHarness(fixture);
  });

  it('is not ended to make room, and the refusal names it', async () => {
    await restartWith({ maxRunners: 1 });
    await say('cron:3600000');
    const second = await newConversation(hub.sessions, fixture);
    await expect(send('two', second)).rejects.toMatchObject({
      code: 'too_many_conversations', details: { scheduled: [{ id: session, number: detail().session.number }] },
    });
    expect(liveClaudes(fixture)).toHaveLength(1);
  });
});

describe('a permission changed while the agent runs', () => {
  const view = () => detail().session;
  const say = async (text: string) => {
    await send(text);
    await finished();
  };
  const modes = () => fakeLog(fixture).filter((entry) => entry.permissionMode).map((entry) => entry.permissionMode);
  const refuse = () => fs.writeFileSync(path.join(fixture.fakeStore, 'mode-error'), '');

  it('takes effect at once, also in a turn and with a wakeup, without a new start', async () => {
    await say('wakeup:3600000');
    await send(`hold:${file('release')}`);
    await until(() => turns().at(-1)!.state === 'running', 'the work');
    await service().update(session, { permissionMode: 'default' });
    expect(modes()).toEqual(['default']);
    expect(view().applied).toMatchObject({ permissionMode: 'default' });
    touch('release');
    await finished();
    await say('again');
    expect(starts()).toHaveLength(1);
    expect(view().schedules).toHaveLength(1);
    // Also to a hub that connects later.
    await restartWith({});
    await until(() => view().applied !== null, 'the runner');
    expect(view().applied).toMatchObject({ permissionMode: 'default' });
  });

  it('that cannot be taken and is stricter starts the agent again as soon as it is free, keeping what a resume keeps', async () => {
    await say('cron:3600000 wakeup:3600000');
    refuse();
    await service().update(session, { permissionMode: 'default' });
    await until(() => starts().length === 2 && view().applied?.permissionMode === 'default', 'the new start');
    expect(view().schedules).toMatchObject([{ recurring: true }]);
    // What the new runner wrote is read just after the connection is made.
    await until(() => turns().at(-1)!.notices.some((notice) => notice.kind === 'schedules_lost'), 'the notice');
    expect(turns().at(-1)!.notices).toContainEqual({ kind: 'schedules_lost', descriptions: ['wake 3600000'] });
  });

  it('that is looser and refused by a claude started to ask waits as other settings do', async () => {
    await service().update(session, { permissionMode: 'default' });
    await say('wakeup:3600000');
    await service().update(session, { permissionMode: 'bypassPermissions' });
    expect(modes()).toEqual(['bypassPermissions']);
    await say('again');
    await pause(600);
    expect(starts()).toHaveLength(1);
    expect(view().applied).toMatchObject({ permissionMode: 'default' });
  });
});

describe('what a subagent schedules', () => {
  it('keeps the conversation until claude lists what it has', async () => {
    await restartWith({ timing: { idleMs: 300 } });
    await send('sub-cron:3600000');
    await finished();
    await pause(1200);
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(detail().session.schedules).toEqual([]);
    await send('cron-list');
    await finished();
    expect(detail().session.schedules).toHaveLength(1);
  });
});

describe('releasing an idle conversation', () => {
  it('still ends a conversation with a schedule when its task is being removed', async () => {
    await send('cron:3600000');
    await finished();
    const { pid } = runnerRecord(fixture, session);
    await service().release(session);
    await until(() => !isAlive(pid), 'the released conversation process to end');
  });
});

describe('settings that need a new start which cannot be made', () => {
  it('leaves the running agent and its schedules alone', async () => {
    await send('cron:3600000');
    await finished();
    await service().update(session, { model: 'sonnet' });
    let refuse = true;
    const check = vi.spyOn(SessionRunners.prototype, 'assertMayRun').mockImplementation(async () => {
      if (refuse) { refuse = false; throw new Error('no room'); }
      throw new Error('unexpected');
    });
    await expect(send('again')).rejects.toThrow('no room');
    check.mockRestore();
    expect(liveClaudes(fixture)).toHaveLength(1);
    expect(detail().session.schedules).toHaveLength(1);
  });

  it('says that the schedules are stopped when the start fails after the end', async () => {
    await send('cron:3600000');
    await finished();
    await service().update(session, { model: 'sonnet' });
    const start = vi.spyOn(SessionRunners.prototype, 'assertMayStart');
    const launch = vi.spyOn(LocalRunnerHost.prototype, 'launch').mockRejectedValue(new Error('cannot'));
    await send('again').catch(() => undefined);
    await until(() => turns().some((turn) => turn.notices.some((notice) => notice.kind === 'schedules_stopped')), 'the notice');
    launch.mockRestore();
    start.mockRestore();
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

describe('a project folder whose name starts with a space', () => {
  it('does not open its neighbour without the space', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', fixture.project, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
    for (const dir of [' app', 'app']) {
      fs.mkdirSync(path.join(fixture.project, dir));
      fs.writeFileSync(path.join(fixture.project, dir, 'a'), '');
    }
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'x');
    hub.db.prepare('UPDATE project_servers SET working_directory = ? WHERE project_id = 1').run(path.join(fixture.project, ' app'));
    await service().trust(1, 'local', path.join(fixture.project, ' app'));
    const create = (cwd: string) => service().create({ projectId: 1, serverName: 'local', cwd, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions' });
    await expect(create(path.join(fixture.project, 'app'))).rejects.toMatchObject({ code: 'outside_project' });
    await expect(create(path.join(fixture.project, ' app'))).resolves.toBeDefined();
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
    hub.db.prepare('UPDATE project_servers SET working_directory = ? WHERE project_id = 1').run(path.join(fixture.project, 'app'));
    await service().trust(1, 'local', path.join(fixture.project, 'app'));
    const create = (cwd: string) => service().create({ projectId: 1, serverName: 'local', cwd, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions' });
    for (const cwd of [fixture.project, path.join(fixture.project, 'other'), path.join(file('wt'), 'other')]) {
      await expect(create(cwd), cwd).rejects.toMatchObject({ code: 'outside_project' });
    }
    await expect(create(path.join(file('wt'), 'app'))).resolves.toMatchObject({ cwd: path.join(file('wt'), 'app') });
    // The worktree itself names the same folder in it: that is where the conversation starts, not at the top.
    await expect(create(file('wt'))).resolves.toMatchObject({ cwd: path.join(file('wt'), 'app') });
    // A worktree whose folder is a link out of it opens nothing.
    fs.mkdirSync(file('outside'));
    fs.rmSync(path.join(file('wt'), 'app'), { recursive: true });
    fs.symlinkSync(file('outside'), path.join(file('wt'), 'app'));
    for (const cwd of [file('wt'), path.join(file('wt'), 'app'), file('outside')]) {
      await expect(create(cwd), cwd).rejects.toMatchObject({ code: 'outside_project' });
    }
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
  // What claude is given goes in the spec, not in the environment or the command line of the runner.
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

describe('archiving a conversation with something scheduled', () => {
  const say = async (text: string) => {
    await send(text);
    await finished();
  };

  it('asks first, and ends it once agreed', async () => {
    await say('cron:3600000');
    await expect(service().archive(session, false)).rejects.toMatchObject({ code: 'schedules_active', details: { schedules: ['job 3600000'] } });
    expect(detail(session).session.archivedAt).toBeNull();
    await service().archive(session, true);
    expect(detail(session).session.archivedAt).not.toBeNull();
    expect(liveClaudes(fixture)).toHaveLength(0);
  });

  it('is still refused for background work', async () => {
    await say('cron:3600000');
    await say(`bg:${file('never')}`);
    await expect(service().archive(session, true)).rejects.toMatchObject({ code: 'background_running' });
  });
});

describe('a process that ends by itself with something scheduled', () => {
  const view = () => detail(session).session;

  it.each(['pid', 'claudePid'] as const)('leaves it listed as not known (%s is killed)', async (which) => {
    await send('cron:3600000');
    await finished();
    expect(view().schedulesUnknown).toBe(false);
    process.kill(runnerRecord(fixture, session)[which], 'SIGKILL');
    await until(() => view().schedulesUnknown, 'the doubt');
    await expect(service().archive(session, false)).rejects.toMatchObject({ code: 'schedules_active' });
  });
});
