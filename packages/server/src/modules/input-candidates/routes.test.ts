import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import inputCandidateRoutes from './routes';
import { evaluateRouteAuth } from '../../shared/auth/routeAuth';
import type { Principal } from '../../shared/auth/Principal';
import { SessionError } from '../sessions/Session';
import type { InputCandidateService } from '../agents/InputCandidateService';
import type { InputCandidateTargetResolver } from './InputCandidateTargetResolver';
import type { ServerConfig } from '../servers/Server';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  clientOperator: { class: 'client', scope: 'operator', id: 1 },
  clientRead: { class: 'client', scope: 'read', id: 2 },
  task7: { class: 'task', id: 7 },
  agent: { class: 'agent' },
};

const server = { name: 'local', type: 'local' } as ServerConfig;
const target = { server, cwd: '/work/project', configDir: null, surface: 'chat' as const };
const ready = {
  state: 'ready' as const,
  candidates: [{
    trigger: '/' as const,
    kind: 'command' as const,
    name: 'review',
    insert: '/review ',
    options: [{ value: 'pr', label: 'PR', insert: '/review pr' }],
  }],
};

let app: FastifyInstance;
afterEach(() => app.close());

interface Fakes {
  resolveSession?: ReturnType<typeof vi.fn>;
  resolveWindow?: ReturnType<typeof vi.fn>;
  list?: ReturnType<typeof vi.fn>;
  unavailable?: ReturnType<typeof vi.fn>;
}

async function build(fakes: Fakes = {}, scopedAuthEnabled = false): Promise<{
  resolveSession: ReturnType<typeof vi.fn>;
  resolveWindow: ReturnType<typeof vi.fn>;
  list: ReturnType<typeof vi.fn>;
  unavailable: ReturnType<typeof vi.fn>;
}> {
  const resolveSession = fakes.resolveSession ?? vi.fn(async () => ({ available: true, harness: 'claude', target }));
  const resolveWindow = fakes.resolveWindow ?? vi.fn(async () => ({ available: true, harness: 'claude', target }));
  const list = fakes.list ?? vi.fn(async () => ready);
  const unavailable = fakes.unavailable ?? vi.fn(() => ({ state: 'unavailable', reason: 'trust_required', candidates: [] }));
  app = Fastify();
  app.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    if (!evaluateRouteAuth(request.principal, request).allowed && scopedAuthEnabled) return reply.status(403).send({ error: 'operator_required' });
  });
  await app.register(inputCandidateRoutes, {
    service: { list, unavailable } as unknown as InputCandidateService,
    resolver: { resolveSession, resolveWindow } as unknown as InputCandidateTargetResolver,
  });
  await app.ready();
  return { resolveSession, resolveWindow, list, unavailable };
}

const get = (query: string, who?: string) => app.inject({
  method: 'GET',
  url: `/api/input-candidates${query}`,
  ...(who ? { headers: { 'x-who': who } } : {}),
});

describe('GET /api/input-candidates: who may call it', () => {
  it.each([true, false])('is for the operator only (scoped=%s)', async (scoped) => {
    const { resolveSession, resolveWindow, list } = await build({}, scoped);
    for (const who of ['task7', 'agent', 'clientRead']) {
      expect((await get('?sessionId=1', who)).statusCode).toBe(403);
      expect((await get('?windowId=2', who)).statusCode).toBe(403);
    }
    expect(resolveSession).not.toHaveBeenCalled();
    expect(resolveWindow).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect((await get('?sessionId=1', 'operator')).statusCode).toBe(200);
    expect((await get('?sessionId=1', 'clientOperator')).statusCode).toBe(200);
  });
});

describe('GET /api/input-candidates: checks', () => {
  it('requires exactly one of sessionId and windowId', async () => {
    const { resolveSession, resolveWindow } = await build();
    for (const query of ['', '?sessionId=1&windowId=2']) {
      const res = await get(query);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'invalid_target' });
    }
    expect(resolveSession).not.toHaveBeenCalled();
    expect(resolveWindow).not.toHaveBeenCalled();
  });

  it.each(['?sessionId=abc', '?sessionId=0', '?windowId=-1', '?sessionId=1&refresh=yes', '?sessionId=1.5'])(
    'refuses the malformed query %s as invalid_request',
    async (query) => {
      const { resolveSession } = await build();
      const res = await get(query);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'invalid_request' });
      expect(resolveSession).not.toHaveBeenCalled();
    },
  );
});

describe('GET /api/input-candidates: answers', () => {
  it('resolves a conversation and returns the service answer with refresh=false by default', async () => {
    const { resolveSession, list } = await build();
    const res = await get('?sessionId=12');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(ready);
    expect(resolveSession).toHaveBeenCalledWith(12);
    expect(list).toHaveBeenCalledWith('claude', target, { refresh: false });
  });

  it('passes refresh=true through', async () => {
    const { list } = await build();
    await get('?sessionId=12&refresh=true');
    expect(list).toHaveBeenCalledWith('claude', target, { refresh: true });
  });

  it('resolves a window by its id', async () => {
    const { resolveWindow, resolveSession } = await build();
    await get('?windowId=34');
    expect(resolveWindow).toHaveBeenCalledWith(34);
    expect(resolveSession).not.toHaveBeenCalled();
  });

  it('returns definitions-only unavailable without calling the harness when the target is not available', async () => {
    const unavailable = vi.fn(() => ({
      state: 'unavailable',
      reason: 'trust_required',
      candidates: [],
    }));
    const { list } = await build({
      resolveSession: vi.fn(async () => ({ available: false, harness: 'claude', reason: 'trust_required' })),
      unavailable,
    });
    const res = await get('?sessionId=5');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ state: 'unavailable', reason: 'trust_required', candidates: [] });
    expect(unavailable).toHaveBeenCalledWith('claude', 'trust_required');
    expect(list).not.toHaveBeenCalled();
  });

  it('passes a null harness through for a window without a worker type', async () => {
    const unavailable = vi.fn(() => ({ state: 'unavailable', reason: 'unsupported_harness', candidates: [] }));
    await build({ resolveWindow: vi.fn(async () => ({ available: false, harness: null, reason: 'unsupported_harness' })), unavailable });
    await get('?windowId=5');
    expect(unavailable).toHaveBeenCalledWith(null, 'unsupported_harness');
  });

  it('answers a SessionError with its status, code and message', async () => {
    await build({ resolveSession: vi.fn(async () => { throw new SessionError(404, 'session_not_found', 'Session not found: 9'); }) });
    const res = await get('?sessionId=9');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Session not found: 9', code: 'session_not_found' });
  });

  it('answers a window not found as 404 window_not_found', async () => {
    await build({ resolveWindow: vi.fn(async () => { throw new SessionError(404, 'window_not_found', 'Window not found: 9'); }) });
    const res = await get('?windowId=9');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'window_not_found' });
  });
});
