import { describe, it, expect, vi, afterEach } from 'vitest';
import Fastify from 'fastify';
import browserRoutes from '../routes';

const AGENT = { type: 'agent', name: 'remote', host: '127.0.0.1', agentPort: 4000, agentToken: 'secret' };
const LIST = { running: true, clientCount: 0, pages: [{ id: 't1', group: 'agent-1', clientCount: 0, url: null }] };

async function status() {
  const app = Fastify();
  app.register(browserRoutes, {
    browserSessionManager: { getStatus: () => ({ running: false, clientCount: 0, pages: [] }) } as never,
    serverRepo: { findByName: () => AGENT } as never,
    browserGroupRepo: {} as never,
  });
  const res = await app.inject({ method: 'GET', url: '/api/browser/status?server=remote' });
  await app.close();
  return res;
}

describe('GET /api/browser/status of an agent server', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('answers the list of the agent', async () => {
    const fetchMock = vi.fn(async () => Response.json(LIST));
    vi.stubGlobal('fetch', fetchMock);

    const res = await status();

    expect(res.json()).toEqual(LIST);
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:4000/api/browser/status',
      expect.objectContaining({ headers: { authorization: 'Bearer secret' } }));
  });

  it.each([
    ['agent_outdated', async () => new Response('', { status: 404 })],
    ['failed', async () => new Response('', { status: 500 })],
    ['failed', async () => Response.json({ pages: 'no' })],
    ['unreachable', async () => { throw new TypeError('fetch failed'); }],
    ['timeout', async () => { throw new DOMException('late', 'TimeoutError'); }],
    ['timeout', async () => ({ ok: true, status: 200, json: async () => { throw new DOMException('late', 'TimeoutError'); } })],
  ])('says %s with a reason, not that nothing is open', async (code, answer) => {
    vi.stubGlobal('fetch', vi.fn(answer));

    const res = await status();

    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ code, error: expect.any(String) });
  });
});
