import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, destroyFixture, fakeLog, startHarness, until, type Fixture, type Harness } from './testing/sessionHarness';

// Each test starts real processes; on a busy machine that takes well over the default timeout.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
  await hub.sessions.service.trust(1, 'local', fixture.project);
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
// As the hub resolves a folder: Windows's temporary folder has a short name that only the native call spells out.
const real = (folder: string) => fs.realpathSync.native(folder);
const create = () => service().create({ projectId: 1, serverName: 'local', cwd: null, taskId: null, model: 'opus', effort: 'high', permissionMode: 'default' });
const view = (id: number) => service().summary(id);
const lastTurn = (id: number) => service().detail(id).turns.at(-1)!;
const starts = () => fakeLog(fixture).filter((entry) => entry.start).map((entry) => entry.start as string[]);
const fileOf = (id: number) => path.join(fixture.fakeStore, `${view(id).harnessSessionId}.jsonl`);
const records = (id: number) => fs.readFileSync(fileOf(id), 'utf8').split('\n').filter(Boolean)
  .map((line) => JSON.parse(line) as { type: string; uuid?: string; message?: { content: { text: string }[] } });
/** The IDs of the replies and messages in a conversation's file. */
const replies = (id: number) => records(id).filter((r) => r.type === 'assistant').map((r) => r.uuid!);
const said = (id: number) => records(id).filter((r) => r.type === 'user').map((r) => r.message!.content[0].text);

async function send(id: number, text: string): Promise<void> {
  await service().send(id, { id: randomUUID(), text, kind: 'typed' });
  await until(() => !['accepted', 'running'].includes(lastTurn(id).state), 'the turn');
}

async function spoken(...texts: string[]): Promise<number> {
  const { id } = await create();
  for (const text of texts) await send(id, text);
  return id;
}

const fork = (source: number, entryUuid: string, over: { cwd?: string; title?: string; requestId?: string } = {}) => hub.sessions.forks.create(source, {
  requestId: over.requestId ?? randomUUID(), entryUuid, title: over.title ?? null, cwd: over.cwd ?? null,
});

const verified = (id: number) => until(() => view(id).forkedFrom?.pending === false, 'the fork to be checked');

describe('forking a conversation with something scheduled', () => {
  const notices = (id: number) => service().detail(id).turns.flatMap((turn) => turn.notices.map((notice) => notice.kind));

  it('says that the jobs run in both, and does not take the fork to have none', async () => {
    const source = await spoken('cron:3600000');
    const { id } = await fork(source, replies(source)[0]);
    await send(id, 'three');
    await until(() => notices(id).includes('schedules_copied'), 'the notice');
    await send(id, 'cron-list');
    expect(view(id).schedules).toMatchObject([{ id: view(source).schedules[0].id }]);
  });

  it('puts a fork in the thread of its source', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    expect(view(id).taskId).toBe(view(source).taskId);
  });

  it('does not know of the fork what it does not know of the source\'s runner', async () => {
    const source = await spoken('one');
    type Live = { work: { schedulesUnknown: boolean } };
    // As for a runner from before `schedules_unknown`: nothing of this is written down.
    const runner = (service() as unknown as { deps: { runners: { get(id: number): Live | null } } }).deps.runners.get(source)!;
    runner.work = { ...runner.work, schedulesUnknown: true };
    const { id } = await fork(source, replies(source)[0]);
    expect(view(id).schedulesUnknown).toBe(true);
  });

  it('says nothing when the source is known to have none', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    await send(id, 'two');
    await verified(id);
    expect(notices(id)).not.toContain('schedules_copied');
    expect(view(id).schedules).toEqual([]);
  });
});

describe('forking a conversation', () => {
  it('starts nothing until a message, then takes over up to the reply and no further, leaving the source as it was', async () => {
    const source = await spoken('one', 'two');
    const before = fs.readFileSync(fileOf(source), 'utf8');
    const [first] = replies(source);

    const { id } = await fork(source, first, { title: 'another way' });
    expect(starts()).toHaveLength(1);
    expect(view(id)).toMatchObject({
      title: 'another way', model: 'opus', effort: 'high', permissionMode: 'default', cwd: real(fixture.project),
      forkedFrom: { sessionId: source, state: 'open', entryUuid: first, pending: true },
    });
    expect(service().detail(source).forks).toEqual([{ sessionId: id, number: view(id).number, title: 'another way', entryUuid: first, archived: false }]);

    await send(id, 'three');
    const from = view(source).harnessSessionId;
    expect(starts().at(-1)!.join(' ')).toContain(`--resume ${from} --resume-session-at ${first} --fork-session --session-id ${view(id).harnessSessionId}`);
    expect(said(id)).toEqual(['one', 'three']);
    expect(replies(id)[0]).toBe(first);
    expect(fs.readFileSync(fileOf(source), 'utf8')).toBe(before);
    await verified(id);

    // The source goes on while the fork's process lives, and the fork is not told.
    await send(source, 'four');
    expect(lastTurn(source).state).toBe('completed');
    expect(said(id)).not.toContain('four');
  });

  it('makes one conversation of one request, and refuses its ID for another reply', async () => {
    const source = await spoken('one', 'two');
    const [first, second] = replies(source);
    const requestId = randomUUID();
    const [a, b] = await Promise.all([fork(source, second, { requestId }), fork(source, second, { requestId })]);
    expect(b.id).toBe(a.id);
    expect(service().list({ archived: false })).toHaveLength(2);
    await expect(fork(source, first, { requestId })).rejects.toMatchObject({ code: 'id_reused', details: { sessionId: a.id } });
    await expect(fork(source, second, { requestId, title: 'another name' })).rejects.toMatchObject({ code: 'id_reused', details: { sessionId: a.id } });
    fs.mkdirSync(path.join(fixture.project, 'sub'));
    await expect(fork(source, second, { requestId, cwd: path.join(fixture.project, 'sub') })).rejects.toMatchObject({ code: 'id_reused' });
    expect((await fork(source, second, { requestId, cwd: fixture.project })).id).toBe(a.id);
  });

  it('refuses what is not a finished reply of the conversation', async () => {
    const source = await spoken('one');
    const message = records(source).find((r) => r.type === 'user')!.uuid!;
    await expect(fork(source, message)).rejects.toMatchObject({ code: 'not_a_finished_reply' });
    await expect(fork(source, randomUUID())).rejects.toMatchObject({ code: 'reply_not_found', status: 404 });
    const unstarted = await fork(source, replies(source)[0]);
    await expect(fork(unstarted.id, replies(source)[0])).rejects.toMatchObject({ code: 'fork_not_started' });
    await expect(hub.sessions.handoff.toTerminal(unstarted.id, false)).rejects.toMatchObject({ code: 'fork_not_started' });
  });

  it('is not opened in a CLI before it was seen to go on from the reply', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    const release = path.join(fixture.root, 'release');
    await service().send(id, { id: randomUUID(), text: `hold:${release}`, kind: 'typed' });
    await until(() => fs.existsSync(fileOf(id)), 'the file of the fork');
    await expect(hub.sessions.handoff.toTerminal(id, false)).rejects.toMatchObject({ code: expect.stringMatching(/^(busy|fork_not_started)$/) });
    fs.writeFileSync(release, '');
    await verified(id);
  });

  it('says that a fork could not be checked when its turns went through', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    await send(id, 'aside');
    await verified(id);
    hub.db.prepare("UPDATE sessions SET fork_source = json_set(fork_source, '$.verified', json('false')) WHERE id = ?").run(id);
    await expect(hub.sessions.handoff.toTerminal(id, false)).rejects.toMatchObject({ code: 'fork_unchecked' });
  });

  it('forks while the source is working, from the reply before', async () => {
    const source = await spoken('one');
    const [first] = replies(source);
    const release = path.join(fixture.root, 'release');
    await service().send(source, { id: randomUUID(), text: `hold:${release}`, kind: 'typed' });
    const { id } = await fork(source, first);
    await send(id, 'aside');
    expect(said(id)).toEqual(['one', 'aside']);
    fs.writeFileSync(release, '');
    await until(() => lastTurn(source).state === 'completed', 'the source');
  });

  it('runs in another worktree when that is chosen, and in no folder outside the project', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', fixture.project, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'first');
    const worktree = path.join(fixture.root, 'worktree');
    git('worktree', 'add', '-q', worktree);
    const outside = path.join(fixture.root, 'outside');
    fs.mkdirSync(outside);
    const source = await spoken('one');
    const [first] = replies(source);

    await expect(fork(source, first, { cwd: outside })).rejects.toMatchObject({ code: 'outside_project' });
    expect(await hub.sessions.forks.preview(source)).toEqual({ uncommitted: 0 });
    fs.writeFileSync(path.join(fixture.project, 'draft'), 'x');
    expect(await hub.sessions.forks.preview(source)).toEqual({ uncommitted: 1 });

    const { id } = await fork(source, first, { cwd: worktree });
    await send(id, 'there');
    expect(fakeLog(fixture).filter((entry) => entry.start).at(-1)!.cwd).toBe(real(worktree));
    expect(fs.existsSync(path.join(worktree, 'draft'))).toBe(false);
  });

  it('counts no changes for a folder that is not a repository, and stops nothing', async () => {
    const source = await spoken('one');
    expect(await hub.sessions.forks.preview(source)).toEqual({ uncommitted: null });
  });

  it('is made once across a restart of the hub, and goes on as itself afterwards', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    hub.close();
    hub = await startHarness(fixture);
    await send(id, 'after the restart');
    await verified(id);
    expect(starts().filter((args) => args.includes('--fork-session'))).toHaveLength(1);
    await service().update(id, { permissionMode: 'bypassPermissions' });
    await send(id, 'again');
    expect(starts().filter((args) => args.includes('--fork-session'))).toHaveLength(1);
    expect(said(id)).toEqual(['one', 'after the restart', 'again']);
  });

  it('can still be used when the source is archived, and says so', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    await service().archive(source, false);
    expect(view(id).forkedFrom).toMatchObject({ sessionId: source, state: 'archived' });
    await send(id, 'alone');
    expect(said(id)).toEqual(['one', 'alone']);
  });

  it('keeps what it was forked from when the row of the source is gone', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0], { title: 'kept' });
    hub.db.prepare('DELETE FROM sessions WHERE id = ?').run(source);
    expect(view(id).forkedFrom).toMatchObject({ sessionId: null, state: 'deleted', title: 'one' });
    await send(id, 'still here');
    expect(said(id)).toEqual(['one', 'still here']);
  });

  it('does not start when the file of the source is gone', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    fs.rmSync(fileOf(source));
    await expect(service().send(id, { id: randomUUID(), text: 'x', kind: 'typed' })).rejects.toMatchObject({ code: 'fork_source_missing' });
    expect(starts().some((args) => args.includes('--fork-session'))).toBe(false);
  });

  it('says why when claude does not find the reply, and starts no empty conversation', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    const file = fileOf(source);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll(replies(source)[0], randomUUID()));
    // The send may be refused, or taken and the turn end with the reason: either way it is said, and nothing is made.
    await service().send(id, { id: randomUUID(), text: 'x', kind: 'typed' }).catch(() => undefined);
    await until(() => lastTurn(id).state !== 'accepted', 'the refusal');
    expect(lastTurn(id).reason).toContain('No message found');
    expect(fs.existsSync(fileOf(id))).toBe(false);
  });

  it('says so when what it takes over was cut off while it was being copied, with the message that was sent', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    const release = path.join(fixture.root, 'release');
    await service().send(id, { id: randomUUID(), text: `hold:${release}`, kind: 'typed' });
    await until(() => fs.existsSync(fileOf(id)) && said(id).length === 2, 'the file of the fork');
    // What a copy cut short leaves: its first line only. Then the process is gone.
    fs.writeFileSync(fileOf(id), `${fs.readFileSync(fileOf(id), 'utf8').split('\n')[0]}\n`);
    process.kill(Number(fakeLog(fixture).filter((entry) => entry.start).at(-1)!.pid), 'SIGKILL');
    await until(() => view(id).problem !== null, 'the fork to be stopped');
    expect(view(id).problem).toBe('fork_incomplete');
    await until(() => lastTurn(id).state === 'failed', 'its turn to say so');
    expect(lastTurn(id)).toMatchObject({ reason: 'fork_incomplete', text: `hold:${release}` });
  });

  it('takes a command as the first message for checked, as a message is', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    await send(id, '/compact');
    await verified(id);
    expect(view(id).problem).toBeNull();
  });

  it('stops a fork that did not go on from the reply asked for', async () => {
    const source = await spoken('one', 'two');
    const { id } = await fork(source, replies(source)[0]);
    fs.writeFileSync(path.join(fixture.fakeStore, 'ignore-resume-at'), '');
    await send(id, 'three');
    await until(() => view(id).problem !== null, 'the fork to be stopped');
    expect(view(id).problem).toBe('fork_point_missing');
    await until(() => lastTurn(id).state === 'failed', 'its turn to say so');
    expect(lastTurn(id).reason).toBe('fork_point_missing');
    await expect(service().send(id, { id: randomUUID(), text: 'four', kind: 'typed' })).rejects.toMatchObject({ code: 'fork_point_missing' });
  });

  it('goes on, saying nothing was carried over, when an earlier version started it as an empty conversation', async () => {
    const source = await spoken('one');
    const { id } = await fork(source, replies(source)[0]);
    // v0.14.0-rc.6 does not know the column: it starts the row's ID as a new conversation.
    const forkSource = hub.db.prepare('SELECT fork_source FROM sessions WHERE id = ?').pluck().get(id);
    hub.db.prepare('UPDATE sessions SET fork_source = NULL WHERE id = ?').run(id);
    await send(id, 'under the earlier version');
    hub.db.prepare('UPDATE sessions SET fork_source = ? WHERE id = ?').run(forkSource, id);

    await send(id, 'after the upgrade');

    expect(view(id)).toMatchObject({ problem: null, forkedFrom: { carried: false, pending: false } });
    expect(service().detail(id).turns.map((turn) => turn.state)).toEqual(['completed', 'completed']);
  });
});
