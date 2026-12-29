import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { HUB_VERSION_HEADER } from '@azito/shared';
import { addHubVersionHeader } from './hubVersionHeader';
import healthRoutes from '../../modules/health/routes';

let app: FastifyInstance | undefined;
afterEach(async () => { await app?.close(); });

describe('the hub version header', () => {
  it('is the version /api/health answers, on every /api answer, errors included', async () => {
    app = Fastify();
    addHubVersionHeader(app, 'dev');
    await app.register(healthRoutes, { deployModeDetector: { detect: () => 'source' } as never, scopedAuthEnabled: false });
    app.get('/api/refused', async (_request, reply) => reply.status(403).send({}));
    app.get('/elsewhere', async () => 'page');

    const health = await app.inject('/api/health');
    expect(health.headers[HUB_VERSION_HEADER]).toBe(health.json().version);
    expect((await app.inject('/api/refused')).headers[HUB_VERSION_HEADER]).toBe('dev');
    expect((await app.inject('/api/none')).headers[HUB_VERSION_HEADER]).toBe('dev');
    expect((await app.inject('/elsewhere')).headers[HUB_VERSION_HEADER]).toBeUndefined();
  });
});
