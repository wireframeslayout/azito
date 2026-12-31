import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import serversRoutes from './routes';
import type { ServersRouteOptions } from './routes';
import { KeyedMutex } from '../../shared/keyedMutex';

// Only local and agent servers are read back: any other stored type would take the server out of every list, for good.
describe('PUT /api/servers/:name with a type', () => {
  it.each(['ssh', 'ssh_disabled', ''])('refuses %j, and changes and ends nothing', async (type) => {
    const server = { name: 'box', type: 'agent', host: 'box', agentPort: 3002, agentToken: 't', isolationIntent: false, defaultMux: 'tmux', muxRuntime: 'system', hostProfile: null };
    const serverRepo = { findByName: () => server, findAll: () => [server], update: vi.fn() };
    const release = vi.fn(async () => []);
    const app = Fastify();
    await app.register(serversRoutes, {
    hasStepRunsAtWork: () => false, serverRepo, serverIsolationMutex: new KeyedMutex(), conversations: { release } } as unknown as ServersRouteOptions);

    const res = await app.inject({ method: 'PUT', url: '/api/servers/box', payload: { type } });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Type must be "local" or "agent"' });
    expect(serverRepo.update).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    await app.close();
  });
});
