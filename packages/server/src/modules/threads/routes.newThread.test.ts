// A thread made along with its first conversation, on a real hub part: nothing of it is left when it is refused.
import { randomUUID } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { KeyedMutex } from '../../shared/keyedMutex';
import { NotificationBus } from '../notifications/NotificationBus';
import { createFixture, destroyFixture, startHarness, type Fixture, type Harness } from '../sessions/testing/sessionHarness';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tasks/tokens/SqliteTaskTokenRepository';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';
import { ThreadArchiveService } from './ThreadArchiveService';
import { ThreadGate } from './ThreadGate';
import { ThreadViews } from './ThreadViews';
import threadRoutes from './routes';
import { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let app: FastifyInstance;
let threadRepo: SqliteThreadRepository;
let notificationBus: NotificationBus;
let updated: number[];

beforeEach(async () => {
  fixture = createFixture();
  hub = await startHarness(fixture);
  await hub.sessions.service.trust(1, 'local', fixture.project);
  hub.db.prepare("INSERT INTO projects (id, name, slug) VALUES (2, 'two', 'two')").run();
  threadRepo = new SqliteThreadRepository(hub.db);
  notificationBus = new NotificationBus();
  updated = [];
  notificationBus.on((event) => { if (event.type === 'thread:updated') updated.push(event.payload.threadId); });
  const archive = new ThreadArchiveService(threadRepo, { holdsBatch: () => false, assertCloseable: vi.fn(), stopSteps: vi.fn(async () => []), close: vi.fn(), reopen: vi.fn() },
    NO_CONVERSATIONS, new ThreadGate(threadRepo, new KeyedMutex()));
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = OPERATOR_PRINCIPAL; });
  await app.register(threadRoutes, {
    threadArchiveService: archive,
    threadRepo,
    threadViews: new ThreadViews(new SqliteThreadViewRepository(hub.db), (ids) => new Map(ids.map((id) => [id, 'idle' as const]))),
    sessionService: hub.sessions.service,
    notificationBus,
    referenceRepo: new SqliteThreadReferenceRepository(hub.db),
    projectRepo: { findById: () => null },
  });
});

afterEach(async () => {
  notificationBus.destroy();
  await app.close();
  hub.close();
  await destroyFixture(fixture);
});

const post = (payload: object) => app.inject({ method: 'POST', url: '/api/threads', payload });
const conversation = (over: object = {}) => ({ serverName: 'local', permissionMode: 'default', ...over });
const count = (table: 'tasks' | 'sessions') => (hub.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('POST /api/threads with a conversation', () => {
  it('makes a thread of a project and its first conversation, named after it', async () => {
    const answer = await post({ projectId: 1, conversation: conversation() });
    expect(answer.statusCode).toBe(201);
    const thread = answer.json();
    expect(thread).toMatchObject({ projectId: 1, title: '', conversationList: [{ id: thread.mainSessionId, projectId: 1 }] });
    expect(thread.conversationId).toBe(thread.mainSessionId);
    expect(hub.db.prepare('SELECT thread_origin, title_from_main FROM tasks WHERE id = ?').get(thread.id))
      .toEqual({ thread_origin: 'thread', title_from_main: 1 });
    expect(updated).toEqual([thread.id]);

    await hub.sessions.service.send(thread.mainSessionId, { id: randomUUID(), text: 'name me', kind: 'typed' });
    await vi.waitFor(() => expect(threadRepo.find(thread.id)!.title).toContain('name me'), { timeout: 30_000 });
  });

  it('keeps a title that was given', async () => {
    const answer = await post({ title: '  Given  ', projectId: 1, conversation: conversation({ projectId: 1 }) });
    expect(answer.json()).toMatchObject({ title: 'Given' });
    expect(hub.db.prepare('SELECT title_from_main FROM tasks WHERE id = ?').get(answer.json().id)).toEqual({ title_from_main: 0 });
  });

  it('makes a thread across projects, listed as one without a project and not among the tasks', async () => {
    const answer = await post({ projectId: null, conversation: conversation({ projectId: 1 }) });
    expect(answer.statusCode).toBe(201);
    expect(answer.json()).toMatchObject({ projectId: null, conversationList: [{ projectId: 1 }] });
    const listed = await app.inject({ method: 'GET', url: '/api/threads?projectId=none' });
    expect(listed.json().threads.map((thread: { id: number }) => thread.id)).toEqual([answer.json().id]);
    expect(new SqliteTaskRepository(hub.db, new SqliteTaskTokenRepository(hub.db)).findAll()).toEqual([]);
  });

  it('gives the same thread for a request sent again', async () => {
    const payload = { projectId: null, conversation: conversation({ projectId: 1, requestId: randomUUID() }) };
    const first = await post(payload);
    const again = await post(payload);
    expect(again.statusCode).toBe(201);
    expect(again.json().id).toBe(first.json().id);
    expect([count('tasks'), count('sessions')]).toEqual([1, 1]);

    const other = await post({ ...payload, projectId: 1 });
    expect(other.json()).toMatchObject({ code: 'id_reused' });
    expect([count('tasks'), count('sessions')]).toEqual([1, 1]);
  });

  it('saves the issue reference with the thread and conversation, and rolls all three back if the reference write fails', async () => {
    const payload = {
      projectId: 1,
      issueReference: { provider: 'github', ref: 'owner/repo#12', title: 'Issue title' },
      conversation: conversation({ requestId: randomUUID() }),
    };
    const made = await post(payload);
    expect(made.statusCode).toBe(201);
    const thread = made.json();
    expect(new SqliteThreadReferenceRepository(hub.db).list(thread.id)).toMatchObject([
      { kind: 'issue', title: 'Issue title', automatic: false, target: { provider: 'github', ref: 'owner/repo#12' } },
    ]);
    expect((await app.inject({ method: 'GET', url: `/api/threads/by-issue?url=${encodeURIComponent('https://github.com/owner/repo/issues/12')}` })).json().threads).toContainEqual({ id: thread.id, title: 'Issue title', archived: false });

    hub.db.exec("CREATE TRIGGER refuse_issue_reference BEFORE INSERT ON thread_references BEGIN SELECT RAISE(ABORT, 'refused'); END");
    const failed = await post({ ...payload, conversation: conversation({ requestId: randomUUID() }) });
    expect(failed.statusCode).toBe(500);
    expect([count('tasks'), count('sessions')]).toEqual([1, 1]);
    expect(hub.db.prepare('SELECT COUNT(*) AS n FROM thread_references').get()).toEqual({ n: 1 });
  });

  it.each([
    'https://github.com/owner/repo/issues/12',
    'https://git.example.test/group/sub/repo/-/issues/12',
  ])('keeps a URL that reads as an issue as an issue reference (%s)', async (url) => {
    const made = await post({ projectId: 1, issueReference: { url, title: 'Issue' }, conversation: conversation({ requestId: randomUUID() }) });
    expect(made.statusCode).toBe(201);
    expect(new SqliteThreadReferenceRepository(hub.db).list(made.json().id)).toMatchObject([{ kind: 'issue', target: { url } }]);
  });

  it('keeps the request without an issue in the form an earlier version wrote, so that a send again is taken as the same', async () => {
    const payload = { projectId: 1, conversation: conversation({ requestId: randomUUID() }) };
    expect((await post(payload)).statusCode).toBe(201);
    const { asked } = hub.db.prepare('SELECT create_request AS asked FROM sessions').get() as { asked: string };
    // Project, server, folder, task, the thread's project and title.
    expect(JSON.parse(asked)).toHaveLength(6);
    expect((await post(payload)).statusCode).toBe(201);
  });

  it('keeps a nonstandard GitLab work item URL as a URL reference', async () => {
    const url = 'https://gitlab.example.test/acme/repo/-/work_items/12';
    const made = await post({ projectId: 1, issueReference: { url, title: 'Work item' }, conversation: conversation({ requestId: randomUUID() }) });
    expect(made.statusCode).toBe(201);
    expect(new SqliteThreadReferenceRepository(hub.db).list(made.json().id)).toMatchObject([
      { kind: 'url', target: { url }, title: 'Work item', automatic: false },
    ]);
  });

  it('names the conversation the request made, also once another is the first of the thread', async () => {
    const payload = { projectId: 1, conversation: conversation({ requestId: randomUUID(), permissionMode: 'bypassPermissions' }) };
    const first = (await post(payload)).json();
    const added = await app.inject({ method: 'POST', url: `/api/threads/${first.id}/conversations`, payload: conversation() });
    await app.inject({ method: 'PATCH', url: `/api/threads/${first.id}`, payload: { mainSessionId: added.json().id } });

    const again = (await post({ ...payload, conversation: { ...payload.conversation, permissionMode: 'default' } })).json();
    expect(again).toMatchObject({ conversationId: first.conversationId, mainSessionId: added.json().id });
    // Nothing was said to it yet: it takes the permission asked for now.
    expect(hub.db.prepare('SELECT permission_mode FROM sessions WHERE id = ?').get(first.conversationId)).toEqual({ permission_mode: 'default' });
  });

  it('refuses a request whose conversation is archived, so that it is asked anew', async () => {
    const payload = { projectId: 1, conversation: conversation({ requestId: randomUUID() }) };
    const made = (await post(payload)).json();
    await hub.sessions.service.archive(made.conversationId, false);
    expect((await post(payload)).json()).toMatchObject({ code: 'request_archived' });
    expect([count('tasks'), count('sessions')]).toEqual([1, 1]);
  });

  it('answers no conversation for a thread made without one', async () => {
    expect((await post({ title: 'bare', projectId: 1 })).json()).toMatchObject({ conversationId: null });
  });

  it.each([
    ['neither a title nor a conversation', { projectId: 1 }, undefined],
    ['no project across projects', { projectId: null, conversation: conversation() }, 'project_required'],
    ['another project than the thread', { projectId: 2, conversation: conversation({ projectId: 1 }) }, 'project_mismatch'],
  ])('refuses %s', async (_what, payload, code) => {
    const answer = await post(payload);
    expect(answer.statusCode).toBe(400);
    if (code) expect(answer.json().code).toBe(code);
    expect([count('tasks'), count('sessions')]).toEqual([0, 0]);
  });

  it('leaves no thread when the folder is not trusted yet or is not one of the project', async () => {
    hub.db.prepare('DELETE FROM project_trust WHERE project_id = 1').run();
    expect((await post({ projectId: 1, conversation: conversation() })).json()).toMatchObject({ code: 'trust_required' });
    expect((await post({ projectId: 1, conversation: conversation({ cwd: fixture.root }) })).statusCode).toBeGreaterThanOrEqual(400);
    expect([count('tasks'), count('sessions')]).toEqual([0, 0]);
  });

  it('leaves no thread when writing the conversation fails', async () => {
    hub.db.exec("CREATE TRIGGER no_conversation BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'no room'); END");
    expect((await post({ projectId: 1, conversation: conversation() })).statusCode).toBe(500);
    expect([count('tasks'), count('sessions')]).toEqual([0, 0]);
  });
});
