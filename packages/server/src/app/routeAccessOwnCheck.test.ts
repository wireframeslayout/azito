// The routes and sockets that check something of their own: the server is assembled as buildServer does it, and each is asked
// without, with a wrong and with the right credential of the kind its access line names. (The agent's server is not the hub.)
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { routeAccess, type RouteAccess } from '@azito/contract';
import { buildServer } from './buildServer';
import { stubWiring } from '../test/stubWiring';
import { DevtoolsToken } from '../modules/browser/devtoolsToken';
import { signUrlToken } from '../shared/auth/signedUrl';
import { AgentSignalService } from '../modules/tasks/turns/AgentSignalService';
import { formatTaskToken } from '../shared/auth/taskTokenFormat';

// The services are stubs, so the answers are not the contract's: only whether the caller was let in matters here.
vi.unmock('../shared/http/registerRoute');

vi.mock('../shared/releaseInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/releaseInfo')>()),
  resolveRoot: () => '/nonexistent-azito-root',
}));

const KEY = Buffer.alloc(32);
const WEBHOOK = `Bearer ${'b'.repeat(64)}`;
const WRONG = `Bearer ${'c'.repeat(64)}`;
type Kind = Extract<RouteAccess, { who: 'own-check' }>['check'];

let app: FastifyInstance;
beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('file')));
  app = Fastify({ exposeHeadRoutes: false });
  // A turn that does not exist: whatever nonce is offered is refused.
  const agentSignalService = new AgentSignalService({ findById: () => undefined } as never, {} as never, {} as never, { record: () => {} } as never);
  await buildServer(app, stubWiring({
    agentSignalService,
    pairingService: { claim: () => ({ ok: false, reason: 'invalid_code' }) },
    wsTickets: { redeem: () => null, issue: () => 'ticket' },
    clientService: { authenticate: () => null },
    taskTokenRepo: { verify: () => true },
    verifyUiToken: (header: string | undefined) => header === `Bearer ${'a'.repeat(64)}`,
    mediaSigningKey: KEY,
  }), 0);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  vi.unstubAllGlobals();
});

const status = async (options: InjectOptions) => (await app.inject(options)).statusCode;

/** How a socket ends: closed by the server with a code, or still open. */
async function socketCode(url: string, authorization?: string): Promise<number | 'open'> {
  let closed: Promise<number | 'open'> | undefined;
  const socket = await app.injectWS(url, { headers: authorization ? { authorization } : {} }, {
    onInit: (ws) => {
      closed = new Promise((resolve) => {
        ws.once('close', (code) => resolve(code));
        setTimeout(() => resolve('open'), 300);
      });
    },
  });
  const result = await closed!;
  socket.terminate();
  return result;
}

const PROBES: Record<Kind, (method: 'GET' | 'POST', url: string) => Promise<void>> = {
  none: async (method, url) => {
    expect([401, 403]).not.toContain(await status({ method, url }));
  },
  'webhook-token': async (method, url) => {
    if ((method as string) === 'WS') {
      expect(await socketCode(url)).toBe(1008);
      expect(await socketCode(url, WRONG)).toBe(1008);
      expect(await socketCode(url, WEBHOOK)).toBe('open');
      return;
    }
    expect(await status({ method, url })).toBe(401);
    expect(await status({ method, url, headers: { authorization: WRONG } })).toBe(401);
    expect(await status({ method, url, headers: { authorization: WEBHOOK } })).not.toBe(401);
  },
  // The webhook token alone proves nothing here.
  'turn-nonce': async (method, url) => {
    const payload = { turnToken: `1.1.${'0'.repeat(32)}`, type: 'progress' };
    for (const headers of [{}, { authorization: WEBHOOK }]) {
      expect([400, 403, 404]).toContain(await status({ method, url, headers, payload }));
    }
  },
  'signed-url': async (method, url) => {
    const rest = url.startsWith('/api/media')
      ? signUrlToken(KEY, 'media', JSON.stringify({ kind: 'storage', projectId: 1, key: 'projects/1/a.png' }), Date.now() + 60_000)
      : `${new DevtoolsToken(KEY).issueSegment()}/@abc/a.js`;
    expect(await status({ method, url: url.replace('1', 'bogus') })).toBe(401);
    expect(await status({ method, url: url.replace('1', rest) })).not.toBe(401);
  },
  'ws-credential': async (_method, url) => {
    expect(await socketCode(`${url}?mode=events`)).toBe(1008);
    expect(await socketCode(`${url}?mode=events&ticket=nope`)).toBe(1008);
    expect(await socketCode(`${url}?mode=events&token=nope`)).toBe(1008);
    expect(await socketCode(`${url}?mode=events&token=${'a'.repeat(64)}`)).toBe('open');
  },
  'pairing-code': async (method, url) => {
    const res = await app.inject({ method, url, payload: { code: 'AAAA-AAAA', kind: 'cli', name: 'x' } });
    // Reached without a token, and refused for the code.
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_code' }]);
  },
};

const ownChecked = Object.entries(routeAccess as Record<string, RouteAccess>)
  .flatMap(([key, access]) => (access.who === 'own-check' ? [[key, access.check] as const] : []));

describe('routes that check their own', () => {
  it.each(ownChecked)('%s asks for %s', async (key, check) => {
    const [method, path] = key.split(' ');
    await PROBES[check](method as 'GET', path.replace(/:\w+|\*/g, '1'));
  });
});

describe('a route that refuses a task key by its own code', () => {
  it('POST /api/ws-ticket refuses it with AZITO_SCOPED_AUTH off', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/ws-ticket', payload: { mode: null },
      headers: { authorization: `Bearer ${formatTaskToken(7, 'b'.repeat(64))}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
