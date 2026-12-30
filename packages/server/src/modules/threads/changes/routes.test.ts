import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../../../shared/auth/Principal';
import threadChangeRoutes from './routes';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  client: { class: 'client', id: 1, scope: 'operator' },
  reader: { class: 'client', id: 2, scope: 'read' },
  task: { class: 'task', id: 1 },
  session: { class: 'session', id: 1, projectId: 1 },
};

let app: FastifyInstance;
const list = vi.fn(async () => ({ places: [], omitted: 0 }));

beforeEach(async () => {
  list.mockClear();
  app = Fastify();
  // The route's own guard alone, as in compat mode where the hook lets a task key pass.
  app.addHook('onRequest', async (request) => { request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator']; });
  await app.register(threadChangeRoutes, {
    threadRepo: { find: (id) => (id === 1 ? ({ id: 1 } as never) : null) },
    threadChanges: { list },
  });
});
afterEach(() => app.close());

const get = (url: string, who = 'operator') => app.inject({ method: 'GET', url, headers: { 'x-who': who } });

describe('GET /api/threads/:id/changes', () => {
  it.each(['task', 'session', 'reader'])('refuses a %s key', async (who) => {
    expect((await get('/api/threads/1/changes', who)).statusCode).toBe(403);
    expect(list).not.toHaveBeenCalled();
  });

  it('answers an operator and an operator client', async () => {
    for (const who of ['operator', 'client']) {
      expect((await get('/api/threads/1/changes', who)).json()).toEqual({ places: [], omitted: 0 });
    }
    expect(list).toHaveBeenLastCalledWith(1, { fresh: false });
  });

  it('passes fresh=1 on', async () => {
    await get('/api/threads/1/changes?fresh=1');
    expect(list).toHaveBeenCalledWith(1, { fresh: true });
  });

  it('answers 404 for an unknown thread and 400 for a malformed request', async () => {
    const unknown = await get('/api/threads/2/changes');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({ error: 'thread_not_found', code: 'thread_not_found' });
    expect((await get('/api/threads/x/changes')).statusCode).toBe(400);
    expect((await get('/api/threads/1/changes?fresh=yes')).statusCode).toBe(400);
  });
});
