import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ActionService } from './ActionService';
import actionRoutes from './routes';
import { SqliteActionRepository } from './SqliteActionRepository';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  task: { class: 'task', id: 1 },
  session: { class: 'session', id: 1, projectId: 1 },
  reader: { class: 'client', id: 1, scope: 'read' },
};

let db: SqliteDatabase;
let app: FastifyInstance;
let threadId: number;

beforeEach(async () => {
  db = openDatabase(':memory:');
  const threads = new SqliteThreadRepository(db);
  threadId = threads.create({ title: 't', projectId: null }).id;
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
  });
  await app.register(actionRoutes, { actionService: new ActionService(new SqliteActionRepository(db), threads, () => {}) });
});

afterEach(async () => {
  await app.close();
  db.close();
});

const body = {
  requestId: '0f8fad5b-d9cb-469f-a165-70867728950e', kind: 'todo', title: 'secret-title', irreversible: true,
  evidence: [{ type: 'reason', text: 'secret-evidence' }],
};

const create = (payload: object = body) => app.inject({ method: 'POST', url: `/api/threads/${threadId}/actions`, payload });

describe('the action routes', () => {
  it.each(['task', 'session', 'reader'])('refuse %s', async (who) => {
    await create();
    for (const [method, url, payload] of [
      ['GET', '/api/actions?state=open', undefined],
      ['GET', '/api/actions/1', undefined],
      ['POST', `/api/threads/${threadId}/actions`, body],
      ['PATCH', '/api/actions/1', { rev: 1 }],
      ['POST', '/api/actions/1/withdraw', { reason: 'no' }],
    ] as const) {
      const response = await app.inject({ method, url, payload, headers: { 'x-who': who } });
      expect(response.statusCode).toBe(403);
    }
  });

  it('answer 201 when made and 200 for the same requestId', async () => {
    const first = await create();
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ irreversible: true, state: 'open', rev: 1, options: [], recommended: null });
    const again = await create();
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
  });

  it('refuse a body without irreversible', async () => {
    const { irreversible: _left, ...without } = body;
    const response = await create(without);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
  });

  it('answer evidence_required when the evidence is left out', async () => {
    const { evidence: _left, ...without } = body;
    const response = await create(without);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'evidence_required' });
    expect(response.body).not.toContain('secret');
  });

  it('list, read, edit and withdraw, with refusals that do not repeat what was written', async () => {
    const { id } = (await create()).json<{ id: number }>();
    expect((await app.inject({ url: `/api/actions?state=open&threadId=${threadId}` })).json()).toHaveLength(1);
    expect((await app.inject({ url: `/api/actions/${id}` })).json()).toMatchObject({ id });
    const edited = await app.inject({ method: 'PATCH', url: `/api/actions/${id}`, payload: { rev: 1, blocks: 'the release' } });
    expect(edited.json()).toMatchObject({ rev: 2, blocks: 'the release', title: 'secret-title' });
    const stale = await app.inject({ method: 'PATCH', url: `/api/actions/${id}`, payload: { rev: 1, blocks: null } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'action_changed', action: { rev: 2 } });
    expect(stale.json<{ error: string }>().error).not.toContain('secret');
    await app.inject({ method: 'POST', url: `/api/actions/${id}/withdraw`, payload: { reason: 'no' } });
    const closed = await app.inject({ method: 'POST', url: `/api/actions/${id}/withdraw`, payload: { reason: 'no' } });
    expect(closed.json()).toEqual({ error: expect.any(String), code: 'action_not_open', state: 'withdrawn' });
    expect((await app.inject({ url: '/api/actions?state=closed' })).json()).toHaveLength(1);
  });

  it('answer 404 for a missing action or thread', async () => {
    expect((await app.inject({ url: '/api/actions/99' })).json()).toMatchObject({ code: 'action_not_found' });
    const response = await app.inject({ method: 'POST', url: '/api/threads/99/actions', payload: body });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'thread_not_found' });
  });
});
