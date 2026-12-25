import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import { contract, type RouteDefinition } from '@azito/contract';
import { registerRoute } from './registerRoute';

const definition = contract['GET /api/chat-commands'] as RouteDefinition;
let app: FastifyInstance;
afterEach(async () => {
  delete definition.access;
  await app.close();
});

async function register(): Promise<RouteOptions> {
  app = Fastify({ exposeHeadRoutes: false });
  const routes: RouteOptions[] = [];
  app.addHook('onRoute', (route) => { routes.push(route); });
  registerRoute(app, 'GET /api/chat-commands', async () => ({ commands: [] }));
  await app.ready();
  return routes[0];
}

describe('registerRoute', () => {
  it('takes method and path from the contract key and hands Fastify no schema', async () => {
    const route = await register();
    expect([route.method, route.url, route.schema]).toEqual(['GET', '/api/chat-commands', undefined]);
    expect(route.config?.auth).toBeUndefined();
  });

  it('passes a declared access on to the auth hook', async () => {
    definition.access = { classes: ['task'], operation: 'chat.list' };
    const route = await register();
    expect(route.config?.auth).toEqual({ classes: ['task'], operation: 'chat.list' });
  });
});
