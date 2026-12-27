// Replacing the hub is the operator's alone, also in compat mode, where the global hook lets a task token through.
import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import systemRoutes from './routes';

async function update(principal: 'operator' | 'task') {
  const startUpdate = vi.fn(async () => ({ started: true }));
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.principal = { class: principal, ...(principal === 'task' ? { id: 1 } : {}) } as never;
  });
  await app.register(systemRoutes, { systemUpdateService: { startUpdate }, channelResolver: {}, misaoService: {} } as never);
  const res = await app.inject({ method: 'POST', url: '/api/system/update', payload: {} });
  await app.close();
  return { status: res.statusCode, started: startUpdate.mock.calls.length };
}

describe('POST /api/system/update', () => {
  it('starts an update for the operator and refuses a task token', async () => {
    expect(await update('operator')).toEqual({ status: 202, started: 1 });
    expect(await update('task')).toEqual({ status: 403, started: 0 });
  });
});
