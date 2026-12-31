import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { ActionService } from '../actions/ActionService';
import { SqliteActionRepository } from '../actions/SqliteActionRepository';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { HeldAnswerService } from './HeldAnswerService';
import heldAnswerRoutes from './routes';
import { actionSource } from './sources/actionSource';
import { SqliteHeldAnswerRepository } from './SqliteHeldAnswerRepository';
import { FakeClock } from './testing/fakeClock';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  task: { class: 'task', id: 1 },
  session: { class: 'session', id: 1, projectId: 1 },
  reader: { class: 'client', id: 1, scope: 'read' },
};

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const body = { id: ID, source: 'action', itemId: '1', rev: '1', answer: { action: 'done' } };

let db: SqliteDatabase;
let app: FastifyInstance;
let service: HeldAnswerService;

beforeEach(async () => {
  db = openDatabase(':memory:');
  const threads = new SqliteThreadRepository(db);
  const actions = new ActionService(new SqliteActionRepository(db), threads, () => {});
  actions.create(threads.create({ title: 't', projectId: null }).id, {
    requestId: '16fd2706-8baf-433b-82eb-8c7fada847da', kind: 'todo', title: 'do it', irreversible: false,
    evidence: [{ type: 'reason', text: 'because' }],
  }, { sessionId: null, runId: null });
  const source = actionSource({ actions, threads, warn: () => {} });
  service = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db), sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, execution_approval: source, run_step: source, run_item: source, automation_fire: source }, blocked: () => null,
    clock: new FakeClock(), delayMs: 5000, changed: () => {}, warn: () => {},
  });
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
  });
  await app.register(heldAnswerRoutes, { heldAnswerService: service });
});

afterEach(async () => {
  service.stop();
  await app.close();
  db.close();
});

const hold = (payload: object = body) => app.inject({ method: 'POST', url: '/api/held-answers', payload });
const post = (path: string) => app.inject({ method: 'POST', url: `/api/held-answers/${ID}/${path}` });

describe('the held answer routes', () => {
  it.each(['task', 'session', 'reader'])('refuse %s', async (who) => {
    for (const [method, url, payload] of [
      ['POST', '/api/held-answers', body],
      // The key of a step's conversation is a `session` one: it answers no step, its own among them.
      ['POST', '/api/held-answers', { ...body, source: 'run_step', answer: { action: 'approve' } }],
      ['GET', '/api/held-answers', undefined],
      ['POST', `/api/held-answers/${ID}/cancel`, undefined],
      ['POST', `/api/held-answers/${ID}/dismiss`, undefined],
    ] as const) {
      const response = await app.inject({ method, url, payload, headers: { 'x-who': who } });
      expect(response.statusCode).toBe(403);
    }
  });

  it('hold (201, then 200 for the same ID), list, and take back', async () => {
    const first = await hold();
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ id: ID, state: 'held', remainingMs: 5000 });
    expect((await hold()).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/held-answers' })).json()).toHaveLength(1);
    expect((await post('cancel')).json()).toMatchObject({ state: 'cancelled' });
    expect((await post('dismiss')).json()).toMatchObject({ code: 'not_returned' });
  });

  it('answer a conflict with the item as it is now', async () => {
    const response = await hold({ ...body, rev: '2' });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'changed', item: { itemId: '1', rev: '1' } });
  });

  it.each([
    ['an answer of the other source', { answer: { action: 'allow', scope: 'once' } }],
    ['an ID that is no UUID', { id: 'x' }],
    ['an unknown source', { source: 'else' }],
  ])('refuse %s with 400', async (_name, over) => {
    const response = await hold({ ...body, ...over });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });
});
