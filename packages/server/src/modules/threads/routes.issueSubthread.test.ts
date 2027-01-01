// A subthread made from an issue: one per issue, `untrusted`, and nothing of its text for a `read` client that an
// imported task would not give.
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KeyedMutex } from '../../shared/keyedMutex';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { NotificationBus } from '../notifications/NotificationBus';
import { SqliteProjectRepository } from '../projects/SqliteProjectRepository';
import { createFixture, startHarness } from '../sessions/testing/sessionHarness';
import tasksRoutes from '../tasks/routes';
import { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';
import { SqliteTaskTokenRepository } from '../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import threadRoutes from './routes';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';
import { ThreadArchiveService } from './ThreadArchiveService';
import { ThreadGate } from './ThreadGate';
import { ThreadViews } from './ThreadViews';

const ISSUE = { url: 'https://github.com/Acme/App/issues/12', title: 'Fix the thing', body: 'written outside' };

let harness: Awaited<ReturnType<typeof startHarness>>;
let app: FastifyInstance;
let threads: SqliteThreadRepository;
let archive: ThreadArchiveService;
let notifications: NotificationBus;
let principal: Principal;

beforeEach(async () => {
  harness = await startHarness(createFixture());
  const db = harness.db;
  threads = new SqliteThreadRepository(db);
  const projects = new SqliteProjectRepository(db, new SqliteWindowRepository(db));
  projects.addRepository(1, 'git@github.com:acme/app.git', undefined, 'github', 'acme', 'app');
  notifications = new NotificationBus();
  archive = new ThreadArchiveService(
    threads, { holdsBatch: () => false, assertCloseable() {}, async stopSteps() { return []; }, async close() {}, reopen() {} },
    NO_CONVERSATIONS, new ThreadGate(threads, new KeyedMutex()),
  );
  principal = OPERATOR_PRINCIPAL;
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = principal; });
  await app.register(threadRoutes, {
    threadArchiveService: archive,
    threadRepo: threads,
    threadViews: new ThreadViews(new SqliteThreadViewRepository(db), (ids) => harness.sessions.service.activitiesOf(ids)),
    sessionService: harness.sessions.service,
    notificationBus: notifications,
    referenceRepo: new SqliteThreadReferenceRepository(db),
    projectRepo: projects,
  });
  await app.register(tasksRoutes, {
    taskRepo: new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db)), windowRepo: new SqliteWindowRepository(db),
  } as never);
});

afterEach(async () => {
  notifications.destroy();
  await app.close();
  harness.close();
});

const add = (parent: number, issue: object = ISSUE) => app.inject({ method: 'POST', url: `/api/threads/${parent}/subthreads/from-issue`, payload: issue });
const parentThread = () => threads.create({ title: 'Parent', projectId: 1 }).id;
const rowOf = (id: number) => harness.db.prepare('SELECT title, description, input_trust, parent_id FROM tasks WHERE id = ?').get(id);

describe('a subthread from an issue', () => {
  it('makes one untrusted subthread with the issue\'s text, and no second when asked again or at once', async () => {
    const parent = parentThread();
    const [first, atOnce] = await Promise.all([add(parent), add(parent)]);
    const again = await add(parent, { ...ISSUE, url: 'https://github.com/acme/app/issues/12', title: 'Renamed' });

    const { threadId } = first.json();
    expect([first.json().created, atOnce.json().created].sort()).toEqual([false, true]);
    expect(atOnce.json().threadId).toBe(threadId);
    expect(again.json()).toEqual({ threadId, created: false, archived: false });
    expect(rowOf(threadId)).toEqual({ title: 'Fix the thing', description: 'written outside', input_trust: 'untrusted', parent_id: parent });
    expect(threads.list({ parentId: parent })).toHaveLength(1);
  });

  it('is per parent and per issue number', async () => {
    const [one, two] = [parentThread(), parentThread()];
    const ids = [
      (await add(one)).json().threadId,
      (await add(two)).json().threadId,
      (await add(one, { ...ISSUE, url: 'https://github.com/acme/app/issues/13' })).json().threadId,
    ];
    expect(new Set(ids).size).toBe(3);
  });

  it('makes its own beside a subthread that only refers to the issue', async () => {
    const parent = parentThread();
    const other = threads.create({ title: 'About something else', projectId: 1, parentId: parent }).id;
    new SqliteThreadReferenceRepository(harness.db).add(other, { kind: 'issue', target: { url: ISSUE.url } }, { kind: 'operator' });

    const made = (await add(parent)).json();
    expect(made.created).toBe(true);
    expect(made.threadId).not.toBe(other);
    expect((await add(parent)).json()).toEqual({ threadId: made.threadId, created: false, archived: false });
  });

  it('takes a subthread linked to the issue by `owner/repo#12` for its own, also an archived one', async () => {
    const parent = parentThread();
    const linked = threads.create({ title: 'Linked', projectId: 1, parentId: parent }).id;
    harness.db.prepare("UPDATE tasks SET source = 'github', source_ref = 'acme/App#12' WHERE id = ?").run(linked);

    expect((await add(parent)).json()).toEqual({ threadId: linked, created: false, archived: false });
    // Another number, and another service's issue of the same name, are other issues.
    expect((await add(parent, { ...ISSUE, url: 'https://github.com/acme/app/issues/1' })).json().created).toBe(true);
    await archive.archive(linked, OPERATOR_PRINCIPAL, { endConversations: false });
    expect((await add(parent)).json()).toEqual({ threadId: linked, created: false, archived: true });
    harness.db.prepare("UPDATE tasks SET source = 'gitlab' WHERE id = ?").run(linked);
    expect((await add(parent)).json().created).toBe(true);
  });

  it('keeps the reference to the issue it was made from as one that cannot be removed', async () => {
    const { threadId } = (await add(parentThread())).json();
    const references = new SqliteThreadReferenceRepository(harness.db);
    const [reference, ...more] = references.list(threadId);

    expect(more).toEqual([]);
    expect(reference).toMatchObject({ kind: 'issue', automatic: true, title: 'Fix the thing' });
    expect(() => references.remove(threadId, reference.id)).toThrow();
  });

  it('answers the archived one instead of making another', async () => {
    const parent = parentThread();
    const { threadId } = (await add(parent)).json();
    await archive.archive(threadId, OPERATOR_PRINCIPAL, { endConversations: false });

    expect((await add(parent)).json()).toEqual({ threadId, created: false, archived: true });
    expect(threads.list({ parentId: parent })).toHaveLength(1);
  });

  it('takes only issues of the project\'s repositories', async () => {
    const parent = parentThread();
    for (const url of [
      'https://github.com/acme/other/issues/12', 'https://example.com/acme/app/issues/12', 'https://github.com/acme/app/pull/12',
    ]) {
      const refused = await add(parent, { ...ISSUE, url });
      expect([refused.statusCode, refused.json().code]).toEqual([400, 'repository_not_registered']);
    }
    expect(threads.list({ parentId: parent })).toHaveLength(0);
  });

  it('gives a `read` client nothing of it before it has run', async () => {
    const { threadId } = (await add(parentThread())).json();
    principal = { class: 'client', id: 2, scope: 'read' };
    expect((await app.inject({ method: 'GET', url: `/api/tasks/${threadId}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/tasks' })).body).not.toContain('written outside');
  });
});
