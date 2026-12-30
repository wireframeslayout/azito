import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contract, notificationEventSchema } from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { ActionService } from '../actions/ActionService';
import { SqliteActionRepository } from '../actions/SqliteActionRepository';
import { actionSource } from '../held-answers/sources/actionSource';
import { sessionRequestSource } from '../held-answers/sources/sessionRequestSource';
import type { AnswerSource, SourceKind } from '../held-answers/AnswerSource';
import { FakeClock } from '../held-answers/testing/fakeClock';
import { SessionRequests } from '../sessions/requests/SessionRequests';
import { SqliteRequestRepository } from '../sessions/requests/SqliteRequestRepository';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import waitingItemRoutes from './routes';
import { SqliteWaitingNamesRepository } from './SqliteWaitingNamesRepository';
import { LIST_LIMIT, WaitingItems } from './WaitingItems';
import { GATHER_MS, WaitingItemsWatcher } from './WaitingItemsWatcher';

let db: SqliteDatabase;
let actions: ActionService;
let requests: SessionRequests;
let threads: SqliteThreadRepository;
let sources: Record<SourceKind, AnswerSource<unknown>>;
let items: WaitingItems;
let warnings: string[];
let parent: number;
let child: number;
let sessionId: number;

/** A source that holds nothing, or fails. */
const stub = (fails = false): AnswerSource<unknown> => ({
  list: () => {
    if (fails) throw new TypeError('secret-title');
    return [];
  },
  read: () => null, detail: async () => null, check: () => {}, answer: async () => {},
});

function action(threadId: number, title = 'do it'): number {
  return actions.create(threadId, {
    requestId: crypto.randomUUID(), kind: 'todo', title, irreversible: false, evidence: [{ type: 'reason', text: 'secret-reason' }],
  }, { sessionId: null, runId: null }).action.id;
}

function ask(requestId: string): void {
  requests.receive({ sessionId, turnId: null, generation: 1, runnerInstance: 1 }, {
    kind: 'request', requestId, requestKind: 'permission', tool: 'Bash', input: { command: 'secret-command' }, suggestions: [],
  });
}

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'Project')").run();
  threads = new SqliteThreadRepository(db);
  parent = threads.create({ title: 'Parent', projectId: 1 }).id;
  child = threads.create({ title: 'Child', projectId: 1, parentId: parent }).id;
  actions = new ActionService(new SqliteActionRepository(db), threads, () => {});
  requests = new SessionRequests(new SqliteRequestRepository(db), () => 'claude');
  sessionId = Number(db.prepare(
    "INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (1, ?, 1, 'local', 'claude', 'h', '/w', 'default')",
  ).run(child).lastInsertRowid);
  sources = {
    action: actionSource({ actions, threads, warn: () => {} }),
    session_request: sessionRequestSource({ requests, warn: () => {}, sessions: new SqliteSessionRepository(db), service: { answer: async () => { throw new Error('not used'); } } }),
    wiki_proposal: stub(),
    run_decision: stub(),
    execution_approval: stub(),
    run_step: stub(),
  };
  warnings = [];
  items = new WaitingItems({ sources, names: new SqliteWaitingNamesRepository(db), held: () => [], warn: (message) => warnings.push(message) });
});

afterEach(() => db.close());

describe('what waits', () => {
  it('is listed oldest first, with what its thread and project are called and without heavy content', () => {
    action(child);
    ask('r1');
    db.prepare("UPDATE pending_requests SET created_at = '2000-01-01 00:00:00'").run();
    const { items: listed, total, unavailable, held } = items.list();
    expect(listed.map((item) => item.source)).toEqual(['session_request', 'action']);
    expect(listed[1]).toMatchObject({ thread: { id: child, title: 'Child', parent: { id: parent, title: 'Parent' } }, project: { id: 1, name: 'Project' } });
    expect({ total, unavailable, held }).toEqual({ total: 2, unavailable: [], held: [] });
    // What a permission request is about is told in `subject`, for the operator's list alone: nowhere else of what is listed.
    expect(listed[0]).toMatchObject({ title: 'Bash', subject: 'secret-command' });
    expect(JSON.stringify(listed.map(({ subject: _subject, ...rest }) => rest))).not.toContain('secret-');
  });

  it('tells which request of a kind a task waits with, and none when it cannot be read', () => {
    const waiting = { source: 'run_decision', itemId: '4', threadId: child, rev: 'r1' };
    sources.run_decision = { ...stub(), list: () => [waiting as never] };
    sources.execution_approval = stub(true);
    expect(items.waitOf(child, 'run_decision')).toEqual({ source: 'run_decision', itemId: '4', rev: 'r1' });
    expect(items.waitOf(parent, 'run_decision')).toBeUndefined();
    expect(items.waitOf(child, 'execution_approval')).toBeUndefined();
    expect(warnings).toEqual(['[waiting-items] execution_approval could not be listed (TypeError)']);
  });

  it('leaves out what is in an archived thread or conversation, and brings it back when restored', () => {
    action(child);
    ask('r1');
    db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(child);
    expect(items.list().items).toEqual([]);
    db.prepare('UPDATE tasks SET archived_at = NULL WHERE id = ?').run(child);
    db.prepare("UPDATE sessions SET archived_at = datetime('now')").run();
    expect(items.list().items.map((item) => item.source)).toEqual(['action']);
    db.prepare('UPDATE sessions SET archived_at = NULL').run();
    expect(items.list().total).toBe(2);
  });

  it('names a source that failed and returns the others, without what it said', () => {
    action(child);
    sources.wiki_proposal = stub(true);
    expect(items.list()).toMatchObject({ unavailable: ['wiki_proposal'], total: 1 });
    expect(warnings).toEqual(['[waiting-items] wiki_proposal could not be listed (TypeError)']);
  });

  it(`returns the oldest ${LIST_LIMIT} and counts them all`, () => {
    for (let i = 0; i <= LIST_LIMIT; i++) action(child, `n${i}`);
    const { items: listed, total } = items.list();
    expect([listed.length, total, listed.at(-1)!.title]).toEqual([LIST_LIMIT, LIST_LIMIT + 1, `n${LIST_LIMIT - 1}`]);
  });

  it('does not tell the sources apart by their names', () => {
    const files = readdirSync(__dirname).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    for (const file of files) {
      expect(readFileSync(join(__dirname, file), 'utf-8'), file).not.toMatch(/['"`](action|session_request|wiki_proposal)['"`]/);
    }
  });
});

describe('the watcher', () => {
  let clock: FakeClock;
  let told: number;
  let watcher: WaitingItemsWatcher;

  beforeEach(() => {
    action(child);
    clock = new FakeClock();
    told = 0;
    watcher = new WaitingItemsWatcher({ items, clock, changed: () => { told++; }, warn: () => {} });
    watcher.start();
  });

  it('tells nothing while the list stays as it is', async () => {
    for (let i = 0; i < 3; i++) {
      watcher.touch();
      await clock.advance(GATHER_MS);
    }
    expect(told).toBe(0);
  });

  it('tells once of a new question, however often it is touched meanwhile', async () => {
    ask('r1');
    watcher.touch();
    await clock.advance(GATHER_MS / 2);
    watcher.touch();
    await clock.advance(GATHER_MS / 2);
    expect(told).toBe(1);
  });

  it('looks no more once stopped', async () => {
    ask('r1');
    watcher.touch();
    watcher.stop();
    await clock.advance(GATHER_MS);
    watcher.touch();
    await clock.advance(GATHER_MS);
    expect(told).toBe(0);
  });
});

describe('the routes', () => {
  const PRINCIPALS: Record<string, Principal> = {
    operator: { class: 'operator' },
    task: { class: 'task', id: 1 },
    session: { class: 'session', id: 1, projectId: 1 },
    reader: { class: 'client', id: 1, scope: 'read' },
  };
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify();
    app.addHook('onRequest', async (request) => {
      request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    });
    await app.register(waitingItemRoutes, { waitingItems: items });
  });

  afterEach(() => app.close());

  const get = (url: string, who = 'operator') => app.inject({ method: 'GET', url, headers: { 'x-who': who } });

  it.each(['task', 'session', 'reader'])('refuse %s', async (who) => {
    for (const url of ['/api/waiting-items', '/api/waiting-items/action/1']) {
      expect((await get(url, who)).statusCode).toBe(403);
    }
  });

  it('answer as the contract says, also for a closed one', async () => {
    const id = action(child);
    ask('r1');
    contract['GET /api/waiting-items'].response.parse((await get('/api/waiting-items')).json());
    actions.answer(id, { rev: 1, answer: { action: 'done' }, answerId: 'a' });
    const closed = (await get(`/api/waiting-items/action/${id}`)).json();
    expect(closed).toMatchObject({ item: { open: false, thread: { title: 'Child' } }, detail: { evidence: [{ text: 'secret-reason' }] } });
    contract['GET /api/waiting-items/:source/:itemId'].response.parse(closed);
    const [request] = items.list().items;
    contract['GET /api/waiting-items/:source/:itemId'].response.parse((await get(`/api/waiting-items/session_request/${request.itemId}`)).json());
  });

  it('answer 404 for what is not there, and 400 for a source there is none of', async () => {
    expect((await get('/api/waiting-items/action/99')).statusCode).toBe(404);
    expect((await get('/api/waiting-items/action/x')).statusCode).toBe(404);
    expect((await get('/api/waiting-items/other/1')).statusCode).toBe(400);
  });

  it('tell of a change with an event that carries nothing', () => {
    expect(notificationEventSchema.parse({ type: 'waiting-items:updated', payload: {} })).toEqual({ type: 'waiting-items:updated', payload: {} });
  });
});
