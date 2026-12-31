import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import browserRoutes from '../routes';
import type { Principal } from '../../../shared/auth/Principal';

const REASON = 'Port 9222 is in use by another program, so the CDP endpoint does not reach this browser.';

async function open(principal?: Principal) {
  const app = Fastify();
  if (principal) app.addHook('onRequest', async (request) => { request.principal = principal; });
  app.register(browserRoutes, {
    browserSessionManager: {
      getOrCreate: async () => ({ cdpProblem: REASON, getOrCreatePage: async () => ({ targetId: 'target-1' }) }),
    } as never,
    serverRepo: { findByName: () => ({ type: 'local', name: 'local' }) } as never,
    browserGroupRepo: { recordOwner: () => {}, callerRun: () => null } as never,
  });
  const res = await app.inject({ method: 'POST', url: '/api/browser/open', payload: { server: 'local' } });
  await app.close();
  return res.json();
}

describe('POST /api/browser/open when the CDP endpoint does not reach the browser', () => {
  it('says why, beside the same endpoint', async () => {
    expect(await open()).toMatchObject({ cdpEndpoint: 'http://127.0.0.1:9222', cdpUnavailable: REASON });
  });

  it('gives a task neither the endpoint nor the reason', async () => {
    const body = await open({ class: 'task', id: 1 } as Principal);
    expect(body.groupId).toMatch(/^agent-/);
    expect(body).not.toHaveProperty('cdpEndpoint');
    expect(body).not.toHaveProperty('cdpUnavailable');
  });
});
