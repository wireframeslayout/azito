import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import type { Principal } from '../../../shared/auth/Principal';
import { evaluateRouteAuth } from '../../../shared/auth/routeAuth';
import { SqliteThreadRepository } from '../SqliteThreadRepository';
import { SqliteThreadReferenceRepository } from './SqliteThreadReferenceRepository';
import threadReferenceRoutes from './routes';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  client: { class: 'client', id: 1, scope: 'operator' },
  reader: { class: 'client', id: 2, scope: 'read' },
  task: { class: 'task', id: 1 },
  session: { class: 'session', id: 1, projectId: 1 },
};

let db: SqliteDatabase;
let threads: SqliteThreadRepository;
let app: FastifyInstance;
let changed: ReturnType<typeof vi.fn<(threadId: number) => void>>;
let base: string;
let threadId: number;

beforeEach(async () => {
  db = openDatabase(':memory:');
  threads = new SqliteThreadRepository(db);
  threadId = threads.create({ title: 't', projectId: null }).id;
  base = `/api/threads/${threadId}/references`;
  changed = vi.fn();
  app = Fastify();
  // buildServer's decision in compat mode, with the principal taken from a header instead of a token.
  app.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    const decision = evaluateRouteAuth(request.principal, request);
    if (!decision.allowed && decision.enforced) return reply.status(403).send({ error: 'operator_required' });
  });
  await app.register(threadReferenceRoutes, { referenceRepo: new SqliteThreadReferenceRepository(db), changed });
});

afterEach(async () => {
  await app.close();
  db.close();
});

const add = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: base, payload });
const PAGE = { kind: 'url', target: { url: 'https://example.com/a' } };

describe('the thread reference routes', () => {
  it.each(['task', 'session', 'reader'])('refuse a %s key on every route', async (who) => {
    const headers = { 'x-who': who };
    const answers = await Promise.all([
      app.inject({ method: 'GET', url: base, headers }),
      app.inject({ method: 'POST', url: base, headers, payload: PAGE }),
      app.inject({ method: 'PATCH', url: `${base}/1`, headers, payload: { title: 'x' } }),
      app.inject({ method: 'DELETE', url: `${base}/1`, headers }),
    ]);
    expect(answers.map((a) => a.statusCode)).toEqual([403, 403, 403, 403]);
    expect(changed).not.toHaveBeenCalled();
  });

  it('let the operator and an operator client read', async () => {
    for (const who of ['operator', 'client']) {
      expect((await app.inject({ method: 'GET', url: base, headers: { 'x-who': who } })).statusCode).toBe(200);
    }
  });

  it('add once, rename and remove, telling of each change only', async () => {
    const first = await add({ ...PAGE, title: 'A' });
    const second = await add(PAGE);
    expect([first.statusCode, first.json().created]).toEqual([201, true]);
    expect([second.statusCode, second.json().created]).toEqual([200, false]);
    expect(second.json().reference).toEqual(first.json().reference);

    const url = `${base}/${first.json().reference.id}`;
    expect((await app.inject({ method: 'PATCH', url, payload: { title: 'B' } })).json()).toMatchObject({ title: 'B' });
    expect((await app.inject({ method: 'PATCH', url, payload: { title: 'B' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url })).json()).toEqual({ ok: true });
    const gone = await app.inject({ method: 'DELETE', url });
    expect([gone.statusCode, gone.json().code]).toEqual([404, 'reference_not_found']);
    expect(changed.mock.calls).toEqual([[threadId], [threadId], [threadId]]);
  });

  it('answer refusals with their status and code', async () => {
    const cases: [Record<string, unknown>, number, string][] = [
      [{ kind: 'url', target: { url: 'file:///etc/passwd' } }, 400, 'invalid_target'],
      [{ kind: 'thread', target: { threadId } }, 400, 'self_reference'],
      [{ kind: 'window', target: { number: 99 } }, 400, 'target_not_found'],
      [{ ...PAGE, title: 'x'.repeat(201) }, 400, 'invalid_request'],
      [{ kind: 'url', target: { url: `https://example.com/${'x'.repeat(2000)}` } }, 400, 'invalid_request'],
      [{ kind: 'issue', target: { url: 'https://github.com/o/r/issues/1', ref: 'o/r#1' } }, 400, 'invalid_request'],
    ];
    for (const [payload, status, code] of cases) {
      const response = await add(payload);
      expect([response.statusCode, response.json().code]).toEqual([status, code]);
    }
    const missing = await app.inject({ method: 'GET', url: '/api/threads/999/references' });
    expect([missing.statusCode, missing.json().code]).toEqual([404, 'thread_not_found']);

    db.prepare("UPDATE tasks SET source = 'github', source_ref = 'o/r#1' WHERE id = ?").run(threadId);
    new SqliteThreadReferenceRepository(db).syncAutomatic(threadId);
    const [issue] = (await app.inject({ method: 'GET', url: base })).json();
    const automatic = await app.inject({ method: 'DELETE', url: `${base}/${issue.id}` });
    expect([automatic.statusCode, automatic.json().code]).toEqual([409, 'automatic_reference']);

    threads.markArchived(threadId, false);
    const archived = await add(PAGE);
    expect([archived.statusCode, archived.json().code]).toEqual([409, 'thread_archived']);
    expect((await app.inject({ method: 'GET', url: base })).statusCode).toBe(200);
    expect(changed).not.toHaveBeenCalled();
  });
});
