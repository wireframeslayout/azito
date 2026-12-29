import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import { contract, routeAccess, type RouteAccess, type RouteDefinition } from '@azito/contract';
import { registerRoute } from './registerRoute';

const definition = contract['GET /api/transcripts/resolve-window'] as RouteDefinition;
const lines = routeAccess as Record<string, RouteAccess>;
const line = lines['GET /api/transcripts/resolve-window'];
let app: FastifyInstance;
afterEach(async () => {
  lines['GET /api/transcripts/resolve-window'] = line;
  delete definition.validateInput;
  await app.close();
});

async function register(): Promise<RouteOptions> {
  app = Fastify({ exposeHeadRoutes: false });
  const routes: RouteOptions[] = [];
  app.addHook('onRoute', (route) => { routes.push(route); });
  registerRoute(app, 'GET /api/transcripts/resolve-window', async () => ({ resolved: false, agentDetected: false }));
  await app.ready();
  return routes[0];
}

describe('registerRoute', () => {
  it('takes method and path from the contract key and hands Fastify no schema', async () => {
    const route = await register();
    expect([route.method, route.url, route.schema]).toEqual(['GET', '/api/transcripts/resolve-window', undefined]);
    expect(route.config?.auth).toBeUndefined();
  });

  it("passes the task access of the route's line on to the auth hook", async () => {
    lines['GET /api/transcripts/resolve-window'] = { who: 'operator', task: { operation: 'transcripts.resolve' } };
    const route = await register();
    expect(route.config?.auth).toEqual({ classes: ['task'], operation: 'transcripts.resolve' });
  });

  it('passes the preHandler and the body limit on', async () => {
    app = Fastify({ exposeHeadRoutes: false });
    const routes: RouteOptions[] = [];
    app.addHook('onRoute', (route) => { routes.push(route); });
    const preHandler = async () => {};
    registerRoute(app, 'GET /api/transcripts/resolve-window', async () => ({ resolved: false, agentDetected: false }), { preHandler, bodyLimit: 10 });
    await app.ready();
    expect([routes[0].preHandler, routes[0].bodyLimit]).toEqual([[preHandler], 10]);
  });

  it('refuses a conditional route without its condition, at compile time and at start', () => {
    app = Fastify();
    const handler = async () => ({ phase: 'p', prompt: '', nextPhase: null });
    // @ts-expect-error a conditional task access: the condition must be given
    expect(() => registerRoute(app, 'GET /api/phase-prompts/:phase', handler)).toThrow('condition go together');
    // @ts-expect-error a route that is not conditional takes no condition
    expect(() => registerRoute(app, 'GET /api/transcripts/resolve-window', async () => ({ resolved: false, agentDetected: false }), { condition: () => true })).toThrow('condition go together');
  });
});

describe('registerRoute with validateInput', () => {
  async function send(url: string, preHandler?: (r: unknown, reply: { status(c: number): { send(b: unknown): unknown } }) => Promise<void>) {
    definition.validateInput = true;
    app = Fastify();
    registerRoute(app, 'GET /api/transcripts/resolve-window', async () => ({ resolved: false, agentDetected: false }), { preHandler: preHandler as never });
    const res = await app.inject({ method: 'GET', url });
    return [res.statusCode, res.json()];
  }

  it('refuses what the contract does not allow, naming fields and no values', async () => {
    expect(await send('/api/transcripts/resolve-window?windowId=a&windowId=secret')).toEqual([400, {
      error: 'Invalid request', code: 'invalid_request', issues: [{ path: 'query.windowId', code: 'invalid_type' }],
    }]);
  });

  it('lets an allowed request through, extra keys included', async () => {
    expect(await send('/api/transcripts/resolve-window?windowId=a&x=1')).toEqual([200, { resolved: false, agentDetected: false }]);
  });

  it("answers the caller's own refusal before looking at the input", async () => {
    const forbid = async (_r: unknown, reply: { status(c: number): { send(b: unknown): unknown } }) => { await reply.status(403).send({ error: 'no' }); };
    expect(await send('/api/transcripts/resolve-window', forbid)).toEqual([403, { error: 'no' }]);
  });
});
