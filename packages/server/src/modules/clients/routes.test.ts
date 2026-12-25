import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import clientRoutes, { type ClientRouteOptions } from './routes';

const client = { id: 3, name: 'phone', kind: 'mobile', scope: 'read', createdAt: 'c', lastUsedAt: null, revokedAt: null };

describe('/api/clients input', () => {
  let app: FastifyInstance;
  const register = vi.fn(() => ({ client, token: 't' }));
  const rename = vi.fn(() => client);

  beforeEach(async () => {
    vi.clearAllMocks();
    app = Fastify();
    app.addHook('onRequest', async (request) => { request.principal = { class: 'operator' }; });
    const clientService = { register, rename, find: (id: number) => (id === 3 ? client : null) };
    await app.register(clientRoutes, { clientService } as unknown as ClientRouteOptions);
  });
  afterEach(() => app.close());

  const send = (method: 'POST' | 'PATCH', url: string, payload?: object) => app.inject({ method, url, payload });

  it('trims the name it stores', async () => {
    expect((await send('POST', '/api/clients', { name: '  phone  ', kind: 'mobile', scope: 'read' })).statusCode).toBe(200);
    expect(register).toHaveBeenCalledWith({ name: 'phone', kind: 'mobile', scope: 'read' }, { class: 'operator' });
    await send('PATCH', '/api/clients/3', { name: ' tablet ' });
    expect(rename).toHaveBeenCalledWith(3, 'tablet', { class: 'operator' });
  });

  it.each([
    ['an unknown field', { name: 'a', kind: 'cli', scope: 'read', extra: 1 }],
    ['a blank name', { name: '  ', kind: 'cli', scope: 'read' }],
    ['a name over 64', { name: 'a'.repeat(65), kind: 'cli', scope: 'read' }],
    ['an unknown scope', { name: 'a', kind: 'cli', scope: 'admin' }],
    ['no body', undefined],
  ])('refuses %s to register', async (_name, payload) => {
    expect((await send('POST', '/api/clients', payload)).statusCode).toBe(400);
    expect(register).not.toHaveBeenCalled();
  });

  it('refuses an unknown field to rename, and answers 404 for no such client', async () => {
    expect((await send('PATCH', '/api/clients/3', { name: 'a', scope: 'operator' })).statusCode).toBe(400);
    expect((await send('PATCH', '/api/clients/abc', { name: 'a' })).statusCode).toBe(404);
    expect(rename).not.toHaveBeenCalled();
  });

  it('refuses in the one shape of the contract, naming fields and no values', async () => {
    const res = await send('POST', '/api/clients', { name: 'a', kind: 'cli', scope: 'secret-value' });
    expect(res.json()).toEqual({ error: 'Invalid request', code: 'invalid_request', issues: [{ path: 'body.scope', code: 'invalid_value' }] });
  });
});
