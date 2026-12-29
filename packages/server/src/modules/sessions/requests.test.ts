// Questions and permission requests: kept before they are shown, answered once, delivered even if the hub ends right
// after the answer, and expired (with the reason) when the claude that asked is gone.
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFixture, deliveries, destroyFixture, fakeLog, openDb, isAlive, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness, type HarnessOptions,
} from './testing/sessionHarness';

import { SqliteRequestRepository } from './requests/SqliteRequestRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const tsx = pathToFileURL(require.resolve('tsx')).href;
let fixture: Fixture;
let hub: Harness;
let session: number;
let waiting: unknown[];

beforeEach(async () => {
  fixture = createFixture();
  waiting = [];
  hub = await startHarness(fixture, { waiting: (event) => waiting.push(event) });
  session = await newConversation(hub.sessions, fixture);
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const detail = () => service().detail(session);
const requests = () => detail().requests;
const turns = () => detail().turns;
const send = (text: string) => service().send(session, { id: randomUUID(), text, kind: 'typed' });
const finished = () => until(() => !['accepted', 'running'].includes(turns().at(-1)!.state), 'the turn');
const open = () => until(() => requests().at(-1)?.state === 'open', 'a request');
const delivered = () => until(() => requests().at(-1)?.state === 'delivered', `delivery (${requests().at(-1)?.state})`);
const answer = (body: Parameters<ReturnType<typeof service>['answer']>[2], id = requests().at(-1)!.id) => service().answer(session, id, body, null);
const responses = () => fakeLog(fixture).filter((e) => e.response).map((e) => (e.response as { response: Record<string, unknown> }).response);
const GOOD = { action: 'answer' as const, answers: [{ selected: ['Blue'] }, { selected: ['A', 'B'], text: 'and more' }] };

async function restartWith(options: HarnessOptions): Promise<void> {
  hub.close();
  hub = await startHarness(fixture, { waiting: (event) => waiting.push(event), ...options });
}

async function ask(text = 'ask'): Promise<void> {
  await send(text);
  await open();
}

describe('a question', () => {
  it('is shown, announced once, and keeps the process while it waits', async () => {
    await restartWith({ timing: { idleMs: 2000 } });
    await ask();
    await new Promise((resolve) => setTimeout(resolve, 4000));
    expect(detail().session.activity).toBe('waiting');
    expect(requests()).toMatchObject([{ kind: 'question', tool: 'AskUserQuestion', state: 'open', input: { questions: [{ header: 'Color' }, { header: 'Extras', multiSelect: true }] } }]);
    expect(waiting).toEqual([expect.objectContaining({ sessionId: session, number: detail().session.number, kind: 'question' })]);
  });

  it('takes several questions, several choices and free text, in the form claude reads', async () => {
    await ask();
    await answer(GOOD);
    await delivered();
    await finished();
    expect(responses()).toEqual([expect.objectContaining({
      behavior: 'allow',
      updatedInput: expect.objectContaining({ answers: { 'Which color?': 'Blue', 'Which extras?': 'A, B, and more' } }),
    })]);
    expect(requests().at(-1)).toMatchObject({ state: 'delivered', input: null });
  });

  it.each([
    ['too few', [{ selected: ['Blue'] }]],
    ['two for a single choice', [{ selected: ['Blue', 'Red'] }, { selected: ['A'] }]],
    ['a choice and a text for a single choice', [{ selected: ['Blue'], text: 'x' }, { selected: ['A'] }]],
    ['a choice that was not offered', [{ selected: ['Green'] }, { selected: ['A'] }]],
    ['nothing', [{ selected: ['Blue'] }, { selected: [] }]],
  ])('refuses an answer with %s and stays open', async (_name, answers) => {
    await ask();
    await expect(answer({ action: 'answer', answers })).rejects.toMatchObject({ code: 'invalid_answer' });
    expect(requests().at(-1)!.state).toBe('open');
  });

  it('is answered once: the second device is told it is answered', async () => {
    await ask();
    const results = await Promise.allSettled([answer(GOOD), answer({ action: 'deny' })]);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['already_answered']);
    await finished();
    expect(responses()).toHaveLength(1);
    await expect(answer(GOOD)).rejects.toMatchObject({ code: 'already_answered' });
  });

  it('can be declined with a reason', async () => {
    await ask();
    await answer({ action: 'deny', message: 'not now' });
    await finished();
    expect(responses()).toEqual([{ behavior: 'deny', message: 'not now' }]);
  });

  it('expires when the turn is stopped', async () => {
    await ask();
    await service().interrupt(session);
    await until(() => requests().at(-1)!.state === 'expired', 'expiry');
    expect(requests().at(-1)).toMatchObject({ reason: 'cancelled' });
    await expect(answer(GOOD)).rejects.toMatchObject({ code: 'request_expired', details: { reason: 'cancelled' } });
  });

  it('expires with the reason when the runner is gone', async () => {
    await ask();
    process.kill(runnerRecord(fixture, session).pid, 'SIGKILL');
    await until(() => requests().at(-1)!.state === 'expired', 'expiry');
    expect(requests().at(-1)!.reason).toBe('runner_lost');
    expect(turns().at(-1)!.state).toBe('broken');
  });

  it('is refused by the runner when no hub is there for long, and says so', async () => {
    await restartWith({ timing: { hublessMs: 300 } });
    await ask();
    const runner = runnerRecord(fixture, session).pid;
    hub.close();
    await until(() => !isAlive(runner), 'the runner to end');
    hub = await startHarness(fixture);
    await until(() => requests().at(-1)!.state === 'expired', 'expiry');
    expect(requests().at(-1)!.reason).toBe('no_hub');
  });
});

describe('what a process was told to allow', () => {
  it('stays with that start after a new conversation, whatever is allowed in the new one', () => {
    const repo = new SqliteRequestRepository(hub.db);
    const current = () => detail().session.harnessSessionId;
    repo.grant(session, ['rule:Bash:a']);
    repo.told(session, '1/1');
    expect(repo.holdsEarlierRules(session, '1/1')).toBe(false);
    new SqliteSessionRepository(hub.db).changeConversation(session, current(), randomUUID());
    repo.grant(session, ['rule:Bash:b']);
    repo.told(session, '1/1');
    expect(repo.holdsEarlierRules(session, '1/1')).toBe(true);
    expect(repo.holdsEarlierRules(session, '1/2')).toBe(false);
  });
});

describe('the list of requests', () => {
  it('has every waiting one, however many closed ones came after', async () => {
    await ask();
    const insert = hub.db.prepare(`
      INSERT INTO pending_requests (session_id, generation, runner_instance, request_id, kind, tool_name, state)
      VALUES (?, 1, 1, ?, 'permission', 'Bash', 'delivered')
    `);
    for (let i = 0; i < 60; i += 1) insert.run(session, `later-${i}`);
    expect(requests().filter((r) => r.state === 'open')).toHaveLength(1);
    expect(requests()).toHaveLength(51);
  });
});

describe('the hub is killed around an answer', () => {
  /** Answers from a hub process that is killed at `step`, then starts a hub again. */
  async function answerFromDyingHub(step: string): Promise<void> {
    const id = requests().at(-1)!.id;
    hub.close();
    const role = path.join(__dirname, 'testing/hubRole.ts');
    const child = spawn(process.execPath, ['--import', tsx, role, JSON.stringify(fixture), String(session), String(id), JSON.stringify(GOOD), step], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const signal = await new Promise((resolve) => child.on('exit', (_code, sig) => resolve(sig)));
    expect(signal, stderr).toBe('SIGKILL');
    hub = await startHarness(fixture);
  }

  it.each(['beforeRespond', 'afterRespond'])('%s: the answer reaches claude once', async (step) => {
    await ask();
    await answerFromDyingHub(step);
    await delivered();
    await finished();
    expect(responses()).toHaveLength(1);
  });

  it('while the gate is closed, an answer that was written down stays with the hub until it opens', async () => {
    await ask();
    let closed: 'upgrade_unconfirmed' | null = 'upgrade_unconfirmed';
    const id = requests().at(-1)!.id;
    hub.close();
    const role = path.join(__dirname, 'testing/hubRole.ts');
    const child = spawn(process.execPath, ['--import', tsx, role, JSON.stringify(fixture), String(session), String(id), JSON.stringify(GOOD), 'beforeRespond'], { stdio: 'ignore' });
    await new Promise((resolve) => child.on('exit', resolve));
    hub = await startHarness(fixture, { blocked: () => closed });
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(requests().at(-1)!.state).toBe('answered');
    expect(responses()).toEqual([]);
    closed = null;
    await delivered();
    await finished();
    expect(responses()).toHaveLength(1);
  });

  it('while the question waits: it is still there, and can be answered', async () => {
    await ask();
    await restartWith({});
    expect(requests().at(-1)).toMatchObject({ state: 'open' });
    await answer(GOOD);
    await delivered();
  });
});

describe('a permission request (a conversation that asks first)', () => {
  beforeEach(async () => {
    await service().update(session, { permissionMode: 'default' });
  });

  const run = async (text: string) => {
    await send(text);
    await finished();
  };

  it('allowed once is asked again', async () => {
    await ask('permit:touch');
    expect(requests().at(-1)).toMatchObject({ kind: 'permission', tool: 'Bash', input: { command: 'touch' }, canAllowForSession: true });
    await answer({ action: 'allow', scope: 'once' });
    await finished();
    expect(responses().at(-1)).toEqual({ behavior: 'allow', updatedInput: { command: 'touch' } });
    await ask('permit:touch');
  });

  it('allowed for the conversation is not asked again, also by the next process, and writes no settings', async () => {
    await restartWith({ timing: { idleMs: 500 } });
    await ask('permit:touch');
    await answer({ action: 'allow', scope: 'session' });
    await finished();
    expect((responses().at(-1) as { updatedPermissions: { type: string; destination: string }[] }).updatedPermissions.map((u) => [u.type, u.destination]))
      .toEqual([['addRules', 'session'], ['addDirectories', 'session']]);
    await run('permit:touch');
    expect(requests()).toHaveLength(1);

    const runner = runnerRecord(fixture, session).pid;
    await until(() => !isAlive(runner), 'the idle end');
    waiting = [];
    await run('permit:touch');
    expect(requests()).toHaveLength(2);
    expect(requests().at(-1)!.state).toBe('delivered');
    expect(waiting).toEqual([]);
    await ask('permit:rm');
    expect(fakeLog(fixture).filter((e) => e.wroteSettings)).toEqual([]);
  });

  it('allowed for the conversation is asked again in the one /clear starts', async () => {
    await ask('permit:touch');
    await answer({ action: 'allow', scope: 'session' });
    await finished();
    await run('/clear');
    const before = runnerRecord(fixture, session).claudePid;
    await ask('permit:touch');
    expect(requests()).toHaveLength(2);
    expect(requests().at(-1)!.state).toBe('open');
    // The process that was told the rule is not the one asking now: claude keeps what it was told while it lives.
    expect(isAlive(before)).toBe(false);
  });

  it('allowed before /clear does not let a restart cut off what the old process still does', async () => {
    await ask('permit:touch');
    await answer({ action: 'allow', scope: 'session' });
    await finished();
    const release = path.join(fixture.root, 'release');
    await run(`bg:${release}`);
    await run('/clear');
    const before = runnerRecord(fixture, session).claudePid;
    // Written down and not sent yet (the hub ended there): the recovery delivers it.
    hub.close();
    const db = openDb(fixture);
    const id = randomUUID();
    new SqliteTurnRepository(db).record({ id, sessionId: session, generation: 1, kind: 'user', body: 'next' });
    db.close();
    hub = await startHarness(fixture);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(isAlive(before)).toBe(true);
    expect(deliveries(fixture, id)).toBe(0);
    fs.writeFileSync(release, '');
    fs.writeFileSync(`${release}.done`, '');
    await until(() => turns().at(-1)!.state === 'completed', 'the held message');
    expect(isAlive(before)).toBe(false);
    expect(deliveries(fixture, id)).toBe(1);
  });

  it('for a file edit, allows edits for the conversation', async () => {
    await ask('edit:a.txt');
    await answer({ action: 'allow', scope: 'session' });
    await finished();
    await run('edit:b.txt');
    expect(requests()).toHaveLength(1);
  });

  it('without a suggestion cannot be allowed for the conversation, only once or not at all', async () => {
    await ask('danger');
    expect(requests().at(-1)!.canAllowForSession).toBe(false);
    await expect(answer({ action: 'allow', scope: 'session' })).rejects.toMatchObject({ code: 'invalid_answer' });
    await expect(answer(GOOD)).rejects.toMatchObject({ code: 'invalid_answer' });
    await answer({ action: 'deny' });
    await finished();
    expect(responses().at(-1)).toMatchObject({ behavior: 'deny', message: expect.any(String) });
  });
});
