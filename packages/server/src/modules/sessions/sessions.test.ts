import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runnerEndpoint } from '../../shared/sessionRunner/sessionFiles';
import { appendReferenceBlock } from '@azito/shared';
import { createReferenceComposer } from '../messages/conversationReferences';
import { RUNNER_FEATURE_PERMISSION_MODE, RUNNER_FEATURE_SCHEDULES_UNKNOWN, RUNNER_FEATURE_TITLE } from '../../shared/sessionRunner/protocol';
import { buildClaudeEnv } from './host/runnerEnv';
import { RunnerLink, RunnerRefusedError } from './host/RunnerLink';
import { uiTokenEnv } from '../../shared/auth/uiTokenEnv';
import { ON_AGENT, createFixture, deliveries, destroyFixture, fakeLog, newConversation, startHarness, until, type Fixture, type Harness, type HarnessOptions } from './testing/sessionHarness';

// Each test starts real processes; on a busy machine that takes well over the default timeout.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
});

afterEach(async () => {
  hub.close();
  await destroyFixture(fixture);
});

const service = () => hub.sessions.service;
const create = (cwd: string | null = null) => service().create({ projectId: 1, serverName: 'local', cwd, taskId: null, model: null, effort: null, permissionMode: 'bypassPermissions' });
const lastTurn = (session: number) => service().detail(session).turns.at(-1)!;
const send = async (session: number, text: string) => (await service().send(session, { id: randomUUID(), text, kind: 'typed' })).turn;
const finished = (session: number) => until(() => !['accepted', 'running'].includes(lastTurn(session).state), 'the turn');
const starts = () => fakeLog(fixture).filter((entry) => entry.start).map((entry) => entry.start as string[]);
const titleRequests = () => fakeLog(fixture).filter((entry) => typeof entry.titleRequest === 'string');

/** Waits until the hub has applied the last `control_response` to a title request of this conversation. */
async function titleAnswerApplied(session: number): Promise<void> {
  const file = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1', 'output.jsonl');
  await until(() => {
    if (!fs.existsSync(file)) return false;
    const records = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { seq: number; data: { type?: string; response?: { request_id?: string } } });
    const answer = records.filter((record) => record.data.type === 'control_response'
      && typeof record.data.response?.request_id === 'string' && record.data.response.request_id.startsWith('title:')).at(-1);
    if (!answer) return false;
    const row = hub.db.prepare('SELECT seq FROM session_cursors WHERE session_id = ?').get(session) as { seq: number } | undefined;
    return (row?.seq ?? 0) >= answer.seq;
  }, 'the title answer to be applied');
}

async function restartWith(options: HarnessOptions): Promise<void> {
  hub.close();
  hub = await startHarness(fixture, options);
}

/** A runner is there while something listens for it: its process record names a live process. */
function runnerPid(session: number, instance = 1): number {
  return (JSON.parse(fs.readFileSync(path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1', `runner-${instance}.json`), 'utf8')) as { pid: number }).pid;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the thread of a conversation', () => {
  const threadOf = (taskId: number) => hub.db.prepare('SELECT project_id, thread_origin, main_session_id FROM tasks WHERE id = ?').get(taskId);
  const inThread = (taskId: number) => service().create({ projectId: 1, serverName: 'local', cwd: null, taskId, model: null, effort: null, permissionMode: 'bypassPermissions' });

  beforeEach(() => service().trust(1, 'local', fixture.project));

  it('is made with a conversation given none, and takes the ones that name it', async () => {
    const first = await create();
    const second = await inThread(first.taskId!);
    expect(second.taskId).toBe(first.taskId);
    expect(threadOf(first.taskId!)).toEqual({ project_id: 1, thread_origin: 'chat', main_session_id: first.id });
  });

  it('is refused when it is archived or of another project, with nothing written', async () => {
    hub.db.prepare("INSERT INTO projects (id, name, slug) VALUES (2, 'other', 'other')").run();
    const other = Number(hub.db.prepare("INSERT INTO tasks (project_id, title) VALUES (2, 'o')").run().lastInsertRowid);
    const archived = Number(hub.db.prepare("INSERT INTO tasks (project_id, title, archived_at) VALUES (1, 'a', datetime('now'))").run().lastInsertRowid);

    await expect(inThread(other)).rejects.toMatchObject({ status: 400, code: 'task_of_another_project' });
    await expect(inThread(99)).rejects.toMatchObject({ status: 400, code: 'task_of_another_project' });
    await expect(inThread(archived)).rejects.toMatchObject({ status: 409, code: 'thread_archived' });
    expect(service().list({ archived: false })).toEqual([]);
  });
});

describe('where a conversation may start', () => {
  it('asks to trust the folder once, with the path resolved on the host', async () => {
    await expect(create()).rejects.toMatchObject({ code: 'trust_required', details: { path: fixture.project } });
    await expect(service().trust(1, 'local', fixture.root)).rejects.toMatchObject({ code: 'folder_moved' });
    await service().trust(1, 'local', fixture.project);
    await expect(create()).resolves.toMatchObject({ cwd: fixture.project, activity: 'idle', permissionMode: 'bypassPermissions' });
  });

  it('refuses a folder outside the project, also through a link, and accepts a sub folder and a git worktree', async () => {
    await service().trust(1, 'local', fixture.project);
    const outside = path.join(fixture.root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(fixture.project, 'link'));
    fs.mkdirSync(path.join(fixture.project, 'sub'));
    await expect(create(outside)).rejects.toMatchObject({ code: 'outside_project' });
    await expect(create(path.join(fixture.project, 'link'))).rejects.toMatchObject({ code: 'outside_project' });
    await expect(create(path.join(fixture.project, 'sub'))).resolves.toMatchObject({ cwd: path.join(fixture.project, 'sub') });

    const git = (...args: string[]) => execFileSync('git', ['-C', fixture.project, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    const worktree = path.join(fixture.root, 'wt');
    git('worktree', 'add', '-q', worktree);
    await expect(create(worktree)).resolves.toMatchObject({ cwd: worktree });
  });

  it('refuses a project with no folder registered', async () => {
    hub.db.prepare('UPDATE project_servers SET working_directory = NULL WHERE project_id = 1').run();
    await expect(create()).rejects.toMatchObject({ code: 'no_project_folder' });
  });

  it('refuses a message before writing it down when the folder is not trusted any more', async () => {
    const session = await newConversation(hub.sessions, fixture);
    hub.db.prepare('DELETE FROM project_trust').run();
    await expect(send(session, 'hi')).rejects.toMatchObject({ code: 'trust_required' });
    expect(service().detail(session).turns).toEqual([]);
  });
});

describe('a conversation', () => {
  let session: number;
  beforeEach(async () => {
    session = await newConversation(hub.sessions, fixture);
  });

  it('creates its thread association and exposes the view activity', () => {
    const row = hub.db.prepare('SELECT s.task_id, t.main_session_id FROM sessions s JOIN tasks t ON t.id = s.task_id WHERE s.id = ?')
      .get(session) as { task_id: number; main_session_id: number | null };
    expect(row.task_id).toBeGreaterThan(0);
    expect(row.main_session_id).toBe(session);
    expect(service().activitiesOf([session]).get(session)).toBe(service().detail(session).session.activity);
  });

  it('names an unnamed conversation after its first message, and leaves a name a person gave', async () => {
    await service().trust(1, 'local', fixture.project);
    const first = await create();
    await send(first.id, 'fix the login\nplease');
    await finished(first.id);
    expect(service().detail(first.id).session).toMatchObject({ title: 'fix the login', lastTurn: 'completed' });
    // The list says which message ended and when, so that a screen can tell one ending from the next.
    const [turn] = service().detail(first.id).turns;
    expect(service().detail(first.id).session).toMatchObject({ lastTurnId: turn!.id, lastTurnEndedAt: turn!.endedAt });
    expect(turn!.endedAt).not.toBeNull();
    const named = await create();
    await service().update(named.id, { title: 'mine' });
    await send(named.id, 'another');
    expect(service().detail(named.id).session.title).toBe('mine');
    await finished(named.id);
  });

  it('does not name a conversation from a notice, and names it from the first typed message after it', async () => {
    const noticeId = randomUUID();
    hub.close();
    hub = await startHarness(fixture);
    await service().trust(1, 'local', fixture.project);
    const chat = await create();
    const notice = await service().send(chat.id, { id: noticeId, text: 'This is a notice from another conversation', kind: 'notice' });
    expect(notice.turn).toMatchObject({ commandId: noticeId, kind: 'notice' });
    expect(service().detail(chat.id).session.title).toBeNull();
    await finished(chat.id);
    expect(service().detail(chat.id).turns[0]).toMatchObject({ kind: 'notice' });
    expect(service().detail(chat.id).session.title).toBeNull();
    const typed = await send(chat.id, 'fix the login\nplease');
    expect(typed.kind).toBe('typed');
    expect(service().detail(chat.id).session.title).toBe('fix the login');
    await finished(chat.id);
  });

  it('refuses the same message ID when it is sent as the other kind', async () => {
    const noticeId = randomUUID();
    hub.close();
    hub = await startHarness(fixture);
    await service().trust(1, 'local', fixture.project);
    const chat = await create();
    await service().send(chat.id, { id: noticeId, text: 'same text', kind: 'notice' });
    await expect(service().send(chat.id, { id: noticeId, text: 'same text', kind: 'typed' })).rejects.toMatchObject({ status: 409, code: 'id_reused' });
    const typedId = randomUUID();
    await finished(chat.id);
    await service().send(chat.id, { id: typedId, text: 'typed text', kind: 'typed' });
    await expect(service().send(chat.id, { id: typedId, text: 'typed text', kind: 'notice' })).rejects.toMatchObject({ status: 409, code: 'id_reused' });
    await finished(chat.id);
  });

  it('keeps one process for the next message, and resumes in a new one after it ended', async () => {
    await restartWith({ timing: { idleMs: 500 } });
    await send(session, 'one');
    await finished(session);
    await send(session, 'two');
    await finished(session);
    expect(starts()).toHaveLength(1);
    expect(starts()[0]).toContain('--session-id');
    await until(() => !alive(runnerPid(session)), 'the idle runner to end');
    await send(session, 'three');
    await finished(session);
    expect(starts()).toHaveLength(2);
    expect(starts()[1]).toContain('--resume');
    expect(lastTurn(session)).toMatchObject({ state: 'completed', usage: { input_tokens: 1 } });
    expect(hub.db.prepare('SELECT count(*) AS n FROM session_commands WHERE body IS NOT NULL').get()).toEqual({ n: 0 });
  });

  it('replaces the name from the first message with the title Claude makes', async () => {
    const text = '最初の発言です\n二行目 title-return:表の並び順が保存されない';
    await send(session, text);
    await until(() => service().detail(session).session.title === '表の並び順が保存されない', 'the title');
    await finished(session);
    expect(titleRequests()).toHaveLength(1);
    expect(titleRequests()[0]).toMatchObject({
      titleRequest: expect.stringMatching(/^title:/),
      description: text,
      persist: false,
    });
    expect(service().detail(session).turns).toHaveLength(1);
  });

  it('keeps a name a person gave, also when the title comes later, and drops a late title', async () => {
    const named = await create();
    await service().update(named.id, { title: '私の名前' });
    await send(named.id, 'title-return:別の名前');
    await finished(named.id);
    expect(titleRequests()).toHaveLength(0);
    expect(service().detail(named.id).session.title).toBe('私の名前');

    const renamed = await create();
    const release = path.join(fixture.root, 'release');
    const titleGo = path.join(fixture.root, 'title-go');
    await send(renamed.id, `hold:${release} title-wait:${titleGo} title-return:後から来た名前`);
    await until(() => titleRequests().length === 1, 'the waiting title request');
    await service().update(renamed.id, { title: '自分で付けた名前' });
    fs.writeFileSync(titleGo, '');
    await titleAnswerApplied(renamed.id);
    expect(service().detail(renamed.id).session.title).toBe('自分で付けた名前');
    fs.writeFileSync(release, '');
    await finished(renamed.id);
    expect(service().detail(renamed.id).session.title).toBe('自分で付けた名前');
  });

  it('tries again on the next message when Claude names nothing, and stops asking once it does', async () => {
    await send(session, 'こんにちは');
    await finished(session);
    await until(() => titleRequests().length === 1, 'the first title request');
    await titleAnswerApplied(session);
    expect(service().detail(session).session.title).toBe('こんにちは');

    const ask = vi.spyOn(RunnerLink.prototype, 'title');
    try {
      await send(session, 'ログインの不具合を直して title-return:ログインの不具合');
      await until(() => service().detail(session).session.title === 'ログインの不具合', 'the second title');
      await finished(session);
      expect(ask).toHaveBeenCalledTimes(1);

      await send(session, '次の発言 title-return:別の題名');
      await finished(session);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(service().detail(session).session.title).toBe('ログインの不具合');
    } finally {
      ask.mockRestore();
    }
  });

  it('asks for a title on no more than the first three messages', async () => {
    const ask = vi.spyOn(RunnerLink.prototype, 'title');
    try {
      for (const text of ['一つ目', '二つ目', '三つ目']) {
        await send(session, text);
        await finished(session);
      }
      expect(ask).toHaveBeenCalledTimes(3);
      await send(session, '四つ目 title-return:遅すぎる題名');
      await finished(session);
      expect(ask).toHaveBeenCalledTimes(3);
      expect(service().detail(session).session.title).toBe('一つ目');
    } finally {
      ask.mockRestore();
    }
  });

  it('uses only the first line and cuts a long title', async () => {
    const multiline = await create();
    await send(multiline.id, 'title-newline');
    await until(() => service().detail(multiline.id).session.title === '一行目', 'the first line');
    await finished(multiline.id);

    const long = await create();
    await send(long.id, 'title-long');
    await until(() => service().detail(long.id).session.title === `${'あ'.repeat(59)}…`, 'the short title');
    await finished(long.id);
  });

  it('asks no title for a notice or for a message it already has', async () => {
    const ask = vi.spyOn(RunnerLink.prototype, 'title');
    try {
      await service().send(session, { id: randomUUID(), text: 'お知らせ title-return:だめ', kind: 'notice' });
      await finished(session);
      expect(ask).not.toHaveBeenCalled();
      expect(service().detail(session).session.title).toBeNull();

      const id = randomUUID();
      const first = await service().send(session, { id, text: '一度だけ', kind: 'typed' });
      const again = await service().send(session, { id, text: '一度だけ', kind: 'typed' });
      expect([first.duplicate, again.duplicate]).toEqual([false, true]);
      expect(ask).toHaveBeenCalledTimes(1);
      await finished(session);
      expect(service().detail(session).session.title).toBe('一度だけ');
    } finally {
      ask.mockRestore();
    }
  });

  it('asks no title of a runner that did not say it can make one', async () => {
    const ask = vi.spyOn(RunnerLink.prototype, 'title');
    try {
      await send(session, '一つ目');
      await finished(session);
      expect(ask).toHaveBeenCalledTimes(1);
      type Live = { features: string[] };
      const runner = (service() as unknown as { deps: { runners: { get(id: number): Live | null } } }).deps.runners.get(session);
      expect(runner?.features).toEqual([RUNNER_FEATURE_TITLE, RUNNER_FEATURE_PERMISSION_MODE, RUNNER_FEATURE_SCHEDULES_UNKNOWN]);
      runner!.features = [];
      await send(session, '二つ目 title-return:返ってこない題名');
      await finished(session);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(service().detail(session).session.title).toBe('一つ目');
    } finally {
      ask.mockRestore();
    }
  });

  // A runner from before `schedules_unknown` writes nothing of the doubt down for the one that replaces it.
  it('still cannot tell of the schedules after a runner from before is replaced for another model', async () => {
    await send(session, '一つ目');
    await finished(session);
    type Live = { features: string[] };
    const runner = (service() as unknown as { deps: { runners: { get(id: number): Live | null } } }).deps.runners.get(session)!;
    runner.features = runner.features.filter((feature) => feature !== RUNNER_FEATURE_SCHEDULES_UNKNOWN);
    await service().update(session, { model: 'sonnet' });
    await send(session, '二つ目');
    await finished(session);
    expect(service().detail(session).session.schedulesUnknown).toBe(true);
  });

  it('delivers a message as usual when asking for a title throws', async () => {
    const ask = vi.spyOn(RunnerLink.prototype, 'title').mockImplementation(() => {
      throw new Error('connection closed');
    });
    try {
      const id = randomUUID();
      const result = await service().send(session, { id, text: '題名を頼めない発言', kind: 'typed' });
      expect(result).toMatchObject({ duplicate: false, turn: { commandId: id, kind: 'typed' } });
      expect(ask).toHaveBeenCalledTimes(1);
      await finished(session);
      expect(deliveries(fixture, id)).toBe(1);
      expect(service().detail(session).session.title).toBe('題名を頼めない発言');
      expect(lastTurn(session).state).toBe('completed');
    } finally {
      ask.mockRestore();
    }
  });

  it('does not end while it works, however long it is quiet', async () => {
    // Longer than a busy machine takes from a runner's start to its message: a runner idle for that long ends, rightly.
    await restartWith({ timing: { idleMs: 2000 } });
    const release = path.join(fixture.root, 'release');
    await send(session, `hold:${release}`);
    await new Promise((resolve) => setTimeout(resolve, 4000));
    // The runner that has the message: a second one when the first ended before it came.
    const { runnerInstance } = service().detail(session).session;
    expect(alive(runnerPid(session, runnerInstance))).toBe(true);
    fs.writeFileSync(release, '');
    await finished(session);
    expect(lastTurn(session).state).toBe('completed');
  });

  it('with no hub for too long, finishes the message it is on and ends; the next hub reads the end', async () => {
    await restartWith({ timing: { hublessMs: 200 } });
    const release = path.join(fixture.root, 'release');
    await send(session, `hold:${release}`);
    const pid = runnerPid(session);
    hub.close();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(alive(pid)).toBe(true);
    fs.writeFileSync(release, '');
    await until(() => !alive(pid), 'the runner to end');
    hub = await startHarness(fixture);
    await finished(session);
    expect(lastTurn(session).state).toBe('completed');
  });

  it('records a failure with its reason, and an end of claude as broken', async () => {
    await send(session, 'fail');
    await finished(session);
    expect(lastTurn(session)).toMatchObject({ state: 'failed', reason: 'it failed' });

    const release = path.join(fixture.root, 'release');
    await send(session, `hold:${release}`);
    await until(() => lastTurn(session).state === 'running', 'the work');
    process.kill(Number(fakeLog(fixture).find((entry) => entry.start)!.pid), 'SIGKILL');
    await finished(session);
    expect(lastTurn(session)).toMatchObject({ state: 'broken', reason: 'claude_exited' });
  });

  it('is interrupted and takes the next message in the same process', async () => {
    await send(session, `hold:${path.join(fixture.root, 'never')}`);
    await expect(service().interrupt(session)).resolves.toEqual({ interrupted: true });
    await finished(session);
    expect(lastTurn(session).state).toBe('interrupted');
    await send(session, 'again');
    await finished(session);
    expect(starts()).toHaveLength(1);
    await expect(service().interrupt(session)).resolves.toEqual({ interrupted: false });
  });

  it('applies changed settings from the next start, and holds a message while it still works with the old ones', async () => {
    const release = path.join(fixture.root, 'release');
    await send(session, `hold:${release}`);
    await service().update(session, { permissionMode: 'default', model: 'sonnet' });
    await expect(send(session, 'next')).rejects.toMatchObject({ code: 'settings_pending' });
    fs.writeFileSync(release, '');
    await finished(session);
    await send(session, 'next');
    await finished(session);
    expect(starts().at(-1)).toEqual(expect.arrayContaining(['--permission-mode', 'default', '--model', 'sonnet', '--resume']));
  });

  it('says why claude did not start, and leaves nothing half done', async () => {
    fs.writeFileSync(fixture.fakeClaude, "process.stderr.write('not logged in'); process.exit(1);");
    // Whether it ended before or after the message reached its input, the answer or the turn carries what it said.
    const error = await send(session, 'hi').then(() => null, (err: Error) => err);
    await finished(session);
    const turn = lastTurn(session);
    expect(['failed', 'broken']).toContain(turn.state);
    expect(error?.message ?? turn.reason).toContain('not logged in');
    expect(starts()).toEqual([]);
  });

  it('says why claude ended, although its end was read before the word that it had the message', async () => {
    fs.writeFileSync(fixture.fakeClaude, "process.stdin.once('data', () => { process.stderr.write('not logged in'); process.exit(1); });");
    const original = RunnerLink.prototype.command;
    vi.spyOn(RunnerLink.prototype, 'command').mockImplementation(async function (this: RunnerLink, command) {
      const receipt = await original.call(this, command);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return receipt;
    });
    const error = await send(session, 'hi').then(() => null, (err: Error) => err);
    await finished(session);
    expect(error?.message ?? lastTurn(session).reason).toContain('not logged in');
  });

  it('starts without the hub\'s tools when they cannot be prepared, and says so in the log', async () => {
    const real = createSecretFileGuard(process.platform, process.env);
    await restartWith({
      secretFileGuard: {
        ...real,
        writeSecretFile: (file: string, content: string) => {
          if (file.endsWith('mcp.json')) throw new Error('denied');
          real.writeSecretFile(file, content);
        },
      } as never,
    });
    await send(session, 'hi');
    await finished(session);
    expect(lastTurn(session).state).toBe('completed');
    expect(starts().at(-1)).not.toContain('--mcp-config');
  });

  it('removes the files of a conversation that went away with its project, at the next start', async () => {
    await send(session, 'hi');
    await finished(session);
    const dir = path.join(fixture.dataDir, 'sessions', `g2-${session}`);
    const pid = runnerPid(session);
    hub.db.prepare('DELETE FROM projects WHERE id = 1').run();
    // A start asks the runner to end and waits a few seconds for it; the files of one that takes longer go at a later start.
    await restartWith({});
    await until(() => !alive(pid), 'the runner to end');
    await restartWith({});
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('takes a message once when it arrives twice at the same time', async () => {
    const id = randomUUID();
    const answers = await Promise.all([service().send(session, { id, text: 'hi', kind: 'typed' }), service().send(session, { id, text: 'hi', kind: 'typed' })]);
    expect(answers.map((answer) => answer.duplicate).sort()).toEqual([false, true]);
    await finished(session);
    expect(service().detail(session).turns).toHaveLength(1);
    expect(deliveries(fixture, id)).toBe(1);
  });

  it('records the message with its references, and takes a resend as the same one whatever they say by then', async () => {
    let name = 'first';
    await restartWith({ composeReferences: (text) => ({ text: appendReferenceBlock(text, [{ number: 'W-7', kind: 'chat', name, project: 'p', server: 'local', state: 'idle' }]) }) });
    const id = randomUUID();
    const release = path.join(fixture.root, 'release');
    const text = `hold:${release}\nask @W-7`;
    await service().send(session, { id, text, kind: 'typed' });
    const recorded = () => hub.db.prepare('SELECT body, body_hash FROM session_commands WHERE id = ?').get(id) as { body: string; body_hash: string };
    expect(recorded().body).toContain('"name":"first"');
    expect(recorded().body_hash).toBe(createHash('sha256').update(text).digest('hex'));
    // The screen is shown the message as it was written.
    expect(service().detail(session).turns[0]!.text).toBe(text);
    name = 'renamed';
    await expect(service().send(session, { id, text, kind: 'typed' })).resolves.toMatchObject({ duplicate: true });
    expect(recorded().body).toContain('"name":"first"');
    fs.writeFileSync(release, '');
    await finished(session);
  });

  it('records a message without references byte for byte, hashed as before', async () => {
    // The turn is held: the text of a finished one is dropped.
    const release = path.join(fixture.root, 'release');
    const text = `hold:${release}\nplain \`@W-7\`,\r\n  a@W-7 and spaces  `;
    const compose = createReferenceComposer({
      conversations: { resolveNumber: () => null, resolveSession: () => null, atWindow: () => null },
      isWindowSleeping: () => false, isWindowWorking: () => false, chatActivity: () => 'idle',
    });
    await restartWith({ composeReferences: (written, sessionId) => compose(written, { sessionId }) });
    const id = randomUUID();
    await service().send(session, { id, text, kind: 'typed' });
    expect(hub.db.prepare('SELECT body, body_hash FROM session_commands WHERE id = ?').get(id))
      .toEqual({ body: text, body_hash: createHash('sha256').update(text).digest('hex') });
    fs.writeFileSync(release, '');
    await finished(session);
  });

  it('takes a resend of a message recorded before references were added to any, without looking them up', async () => {
    const id = randomUUID();
    await service().send(session, { id, text: 'tell @W-7', kind: 'typed' });
    await finished(session);
    const composeReferences = vi.fn(() => ({ refusal: { status: 409 as const, code: 'reference_not_found' as const, error: 'gone', numbers: ['W-7'] } }));
    await restartWith({ composeReferences });
    await expect(service().send(session, { id, text: 'tell @W-7', kind: 'typed' })).resolves.toMatchObject({ duplicate: true });
    expect(composeReferences).not.toHaveBeenCalled();
  });

  it('refuses a message whose references name nothing before writing it down, and never looks into a notice', async () => {
    await restartWith({ composeReferences: () => ({ refusal: { status: 409, code: 'reference_not_found', error: 'gone', numbers: ['W-9'] } }) });
    await expect(send(session, 'ask @W-9')).rejects.toMatchObject({ status: 409, code: 'reference_not_found', details: { numbers: ['W-9'] } });
    expect(service().detail(session).turns).toEqual([]);
    await service().send(session, { id: randomUUID(), text: 'notice about @W-9', kind: 'notice' });
    await finished(session);
    expect(service().detail(session).turns).toHaveLength(1);
  });

  it('rejects the same ID for another message, and is archived only when idle', async () => {
    const id = randomUUID();
    const release = path.join(fixture.root, 'release');
    await service().send(session, { id, text: `hold:${release}`, kind: 'typed' });
    await expect(service().send(session, { id, text: 'other', kind: 'typed' })).rejects.toMatchObject({ code: 'id_reused' });
    await expect(service().archive(session, false)).rejects.toMatchObject({ code: 'busy' });
    fs.writeFileSync(release, '');
    await finished(session);
    const pid = runnerPid(session);
    await service().archive(session, false);
    expect(fs.existsSync(path.join(fixture.dataDir, 'sessions', `g2-${session}`))).toBe(false);
    await until(() => !alive(pid), 'the runner to end');
    expect(deliveries(fixture, id)).toBe(1);
    await expect(send(session, 'hi')).rejects.toMatchObject({ code: 'archived' });
    // Written down before: answered as that, so that a sender that lost the answer does not take it for never sent.
    await expect(service().send(session, { id, text: `hold:${release}`, kind: 'typed' })).resolves.toMatchObject({ duplicate: true });
  });

  // The test dials the runner where the hub's own machine would put it.
  it.skipIf(ON_AGENT)('is heard only by a hub of the same database generation that has the key', async () => {
    const release = path.join(fixture.root, 'release');
    await send(session, `hold:${release}`);
    const dir = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1');
    expect(fs.existsSync(path.join(dir, 'spec-1.json'))).toBe(false);
    const key = fs.readFileSync(path.join(dir, 'key'), 'utf8');
    const endpoint = runnerEndpoint(process.platform, dir, key, 1, process.getuid!());
    const handlers = { onRecord: () => {}, onPartial: () => {}, onSettings: () => {}, onWork: () => {}, onClose: () => {} };
    const auth = { key, dbGeneration: 2, sessionGeneration: 1, afterSeq: 0 };
    await expect(RunnerLink.connect(endpoint, { ...auth, dbGeneration: 3 }, handlers)).rejects.toMatchObject({ reason: 'other_db_generation' });
    await expect(RunnerLink.connect(endpoint, { ...auth, key: 'x' }, handlers)).rejects.toBeInstanceOf(RunnerRefusedError);
    fs.writeFileSync(release, '');
  });

  // What a window the user opens is given (the UI token and where the hub is), and nothing else of the hub's.
  it('starts claude with what a window of the user is given, and none of the hub\'s own environment', async () => {
    const token = randomUUID();
    const warned: string[] = [];
    await restartWith({ claudeEnv: () => ({ AZITO_URL: 'http://127.0.0.1:1', AZITO_PREFIX: '', ...uiTokenEnv(token) }), warn: (m) => warned.push(m) });
    const before = { ...process.env };
    Object.assign(process.env, { AZITO_UI_TOKEN: 'x', AZITO_WEBHOOK_TOKEN: 'x', AZITO_MASTER_KEY: 'x', AZITO_AGENT_TOKEN: 'x', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', TMUX_PANE: '%1' });
    try {
      await send(session, 'hi');
      await finished(session);
    } finally {
      process.env = before;
    }
    const start = fakeLog(fixture).find((entry) => entry.start)!;
    expect((start.env as string[]).filter((name) => /^(AZITO_|CLAUDE|TMUX)/.test(name)))
      .toEqual(['AZITO_HEADLESS_SESSION', 'AZITO_PREFIX', 'AZITO_URL', 'AZITO_UI_TOKEN'].sort());
    expect(start.uiHash).toBe(createHash('sha256').update(token).digest('hex'));
    // Nowhere but in that environment: no file that stays (the database among them), no log, no answer.
    const kept = (fs.readdirSync(fixture.root, { recursive: true, encoding: 'utf8' }))
      .map((name) => path.join(fixture.root, name))
      .filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(file).includes(token));
    expect(kept).toEqual([]);
    expect(JSON.stringify([warned, service().detail(session)]).includes(token)).toBe(false);
  });

  it('gives a changed token from the next start on', async () => {
    let token = randomUUID();
    await restartWith({ claudeEnv: () => uiTokenEnv(token), timing: { idleMs: 2000 } });
    await send(session, 'one');
    await finished(session);
    token = randomUUID();
    await until(() => !alive(runnerPid(session, service().detail(session).session.runnerInstance)), 'the idle runner to end');
    // What a start that never read its spec left goes at the next one.
    const left = path.join(fixture.dataDir, 'sessions', `g2-${session}`, '1', 'spec-9.json');
    // As a Windows guard that was killed before its rename leaves it.
    const unrenamed = path.join(path.dirname(left), '.spec-9.json.1234.0a1b2c3d4e5f.tmp');
    if (!ON_AGENT) {
      fs.writeFileSync(unrenamed, token);
      fs.writeFileSync(left, token);
      fs.utimesSync(left, 0, 0); // long past the time a start takes: nothing is starting from it
    }
    await send(session, 'two');
    await until(() => fakeLog(fixture).filter((entry) => entry.start).length === 2, 'the second start');
    expect(fakeLog(fixture).filter((entry) => entry.start)[1].uiHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect([left, unrenamed].filter((file) => fs.existsSync(file))).toEqual([]);
  });
});

describe('the environment of claude', () => {
  it('matches Windows names whatever their case and sets the configuration folder', () => {
    const env = buildClaudeEnv('win32', { Path: 'p', systemroot: 'r', ANTHROPIC_API_KEY: 'k', Azito_Ui_Token: 't' }, 'C:\\cfg');
    expect(env).toEqual({ Path: 'p', systemroot: 'r', ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: 'C:\\cfg' });
  });
});
