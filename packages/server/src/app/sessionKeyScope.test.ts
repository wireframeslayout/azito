// The key of a conversation against every route of the hub, assembled as buildServer does it: its holder is a command run by
// an agent as much as the agent's tools, so it must open the MCP endpoint and nothing else, with AZITO_SCOPED_AUTH off too.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { routeAccess, type RouteAccess } from '@azito/contract';
import { buildServer } from './buildServer';
import { stubWiring } from '../test/stubWiring';
import { sessionKeyFormat } from '../shared/auth/resolvePrincipal';

// The services are stubs, so the answers are not the contract's: only whether the caller was let in matters here.
vi.unmock('../shared/http/registerRoute');

vi.mock('../shared/releaseInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/releaseInfo')>()),
  resolveRoot: () => '/nonexistent-azito-root',
}));

const KEY = sessionKeyFormat.format(1, 'd'.repeat(64));
const headers = { authorization: `Bearer ${KEY}` };

/** The routes that look at a token at all; what remains takes a credential of its own (routeAccessOwnCheck.test.ts). */
const guarded = Object.entries(routeAccess as Record<string, RouteAccess>)
  .filter(([key, access]) => !key.startsWith('WS ') && access.who !== 'own-check');
const sockets = Object.keys(routeAccess).filter((key) => key.startsWith('WS '));

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify({ exposeHeadRoutes: false });
  await buildServer(app, stubWiring({
    mcp: {
      keys: { authenticate: (keyId: number) => (keyId === 1 ? { class: 'session', id: 1, projectId: 1 } : null) },
      protocol: { handle: async () => ({ status: 200, body: { jsonrpc: '2.0', id: 1, result: {} } }) },
    },
    clientService: { authenticate: () => null },
    taskTokenRepo: { verify: () => false },
    wsTickets: { redeem: () => null, issue: () => 'ticket' },
    verifyUiToken: () => false,
  }), 0);
  await app.ready();
});
afterAll(async () => { await app.close(); });

describe('the key of a conversation', () => {
  it('is let into the MCP endpoint and refused by every other route', async () => {
    const answers = await Promise.all(guarded.map(async ([key]) => {
      const [method, url] = key.split(' ') as ['GET', string];
      const res = await app.inject({ method, url: url.replace(/:\w+|\*/g, '1'), headers, payload: method === 'GET' ? undefined : { jsonrpc: '2.0', id: 1, method: 'ping' } });
      return [key, res.statusCode] as const;
    }));
    expect(guarded.length).toBeGreaterThan(100);
    const open = Object.fromEntries(answers.filter(([, status]) => status !== 403 && status !== 401));
    expect(open).toEqual({ 'GET /api/mcp': 405, 'POST /api/mcp': 200 });
  });

  it('opens no socket', async () => {
    for (const socket of sockets) {
      const url = socket.slice('WS '.length);
      const tried = [url, `${url}${url.includes('?') ? '&' : '?'}token=${KEY}`];
      for (const target of tried) {
        let closed: Promise<number | 'open'> | undefined;
        const ws = await app.injectWS(target, { headers }, {
          onInit: (opened) => {
            closed = new Promise((resolve) => {
              opened.once('close', (code) => resolve(code));
              setTimeout(() => resolve('open'), 300);
            });
          },
        }).catch(() => null);
        if (ws === null) continue; // refused before the upgrade
        expect([target, await closed!]).toEqual([target, 1008]);
        ws.terminate();
      }
    }
  });
});
