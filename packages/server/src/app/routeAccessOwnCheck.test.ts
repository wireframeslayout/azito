// The routes and sockets that check something of their own: the server is assembled as buildServer does it, and each is asked
// without, with a wrong and with the right credential of the kind its access line names. (The agent's server is not the hub.)
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { routeAccess, type RouteAccess } from '@azito/contract';
import { buildServer } from './buildServer';
import { stubWiring } from '../test/stubWiring';
import { DevtoolsToken } from '../modules/browser/devtoolsToken';
import { signUrlToken } from '../shared/auth/signedUrl';
import { AgentSignalService } from '../modules/tasks/turns/AgentSignalService';
import { PairingService } from '../modules/clients/PairingService';
import { PairingAttemptLimiter } from '../modules/clients/PairingAttemptLimiter';
import { SqlitePairingCodeRepository } from '../modules/clients/SqlitePairingCodeRepository';
import { buildTurnToken } from '../modules/tasks/turns/AgentTurn';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { OPERATOR_PRINCIPAL } from '../shared/auth/Principal';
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
const TURN = { id: 1, taskId: 2, unitId: null, nonce: '0'.repeat(32), status: 'running' };
/** The last character of a credential changed to another one of the same alphabet. */
const almost = (value: string) => value.slice(0, -1) + (value.endsWith('2') ? '3' : '2');

let db: SqliteDatabase;
let pairingService: PairingService;
type Kind = Extract<RouteAccess, { who: 'own-check' }>['check'];

let app: FastifyInstance;
let origin: string;
beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('file')));
  app = Fastify({ exposeHeadRoutes: false });
  // One running turn, and the real checks of its nonce and of a pairing code.
  const turns = { findById: (id: number) => (id === TURN.id ? TURN : undefined), appendEvent: () => {} };
  const audit = { record: () => {} } as never;
  const agentSignalService = new AgentSignalService(turns as never, { emitSignal: () => {} } as never, {} as never, audit);
  db = openDatabase(':memory:');
  const clients = { register: () => ({ client: {}, token: 'issued' }) } as never;
  pairingService = new PairingService(new SqlitePairingCodeRepository(db), clients, new PairingAttemptLimiter(), audit);
  await buildServer(app, stubWiring({
    agentSignalService,
    pairingService,
    wsTickets: { redeem: () => null, issue: () => 'ticket' },
    clientService: { authenticate: () => null },
    taskTokenRepo: { verify: () => true },
    verifyUiToken: (header: string | undefined) => header === `Bearer ${'a'.repeat(64)}`,
    mediaSigningKey: KEY,
  }), 0);
  origin = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http', 'ws');
});
afterAll(async () => {
  await app.close();
  db.close();
  vi.unstubAllGlobals();
});

const status = async (options: InjectOptions) => (await app.inject(options)).statusCode;

/** How a socket ends: closed by the server with a code, or still open. */
async function socketCode(url: string, authorization?: string): Promise<number | 'open'> {
  const socket = new WebSocket(`${origin}${url}`, { headers: authorization ? { authorization } : {} });
  const result = await new Promise<number | 'open'>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('close', (code) => resolve(code));
    socket.once('open', () => setTimeout(() => resolve('open'), 300));
  });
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
  // The webhook token alone proves nothing here; each part of the turn token is checked.
  'turn-nonce': async (method, url) => {
    const signal = (turnToken: string, headers = {}) => status({ method, url, headers, payload: { turnToken, type: 'progress' } });
    const token = buildTurnToken(TURN);
    expect(await signal(token)).toBe(200);
    expect(await signal(almost(token))).toBe(403);
    expect(await signal(buildTurnToken({ ...TURN, taskId: TURN.taskId + 1 }))).toBe(403);
    expect(await signal(buildTurnToken({ ...TURN, id: TURN.id + 1 }))).toBe(404);
    expect(await signal(almost(token), { authorization: WEBHOOK })).toBe(403);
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
    const { code } = pairingService.issue('read', OPERATOR_PRINCIPAL);
    const claim = (value: string) => app.inject({ method, url, payload: { code: value, kind: 'cli', name: 'x' } });
    const refused = await claim(almost(code));
    expect([refused.statusCode, refused.json()]).toEqual([400, { error: 'invalid_code' }]);
    expect((await claim(code)).statusCode).toBe(200);
    // Spent: the same code gives no second token.
    expect((await claim(code)).statusCode).toBe(400);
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
