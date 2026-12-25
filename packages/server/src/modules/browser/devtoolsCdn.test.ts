// The CDN's error statuses are passed on, and the contract has them (the global contract check watches the answer).
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import devtoolsRoutes from './devtools';

afterEach(() => vi.unstubAllGlobals());

describe('GET /devtools-fe/*', () => {
  it.each([403, 404, 429, 502])('answers the CDN\'s %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status })));
    const app = Fastify();
    await app.register(devtoolsRoutes, { serverRepo: {}, browserSessionManager: {} } as never);
    const res = await app.inject({ url: '/devtools-fe/@abc/missing.js' });
    expect([res.statusCode, res.json()]).toEqual([status, { error: `CDN returned ${status}` }]);
    await app.close();
  });
});
