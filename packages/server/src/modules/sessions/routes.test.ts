import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateRouteAuth } from '../../shared/auth/routeAuth';
import type { Principal } from '../../shared/auth/Principal';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import sessionRoutes from './routes';
import { SessionError } from './Session';
import type { SessionService } from './SessionService';
import type { AdoptWindow } from './AdoptWindow';
import type { SessionHandoff } from './SessionHandoff';
import type { SessionForks } from './SessionForks';
import type { SessionTranscript } from './SessionTranscript';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  task7: { class: 'task', id: 7 },
  agent: { class: 'agent' },
};

let app: FastifyInstance;
afterEach(() => app.close());

/** buildServer's decision, with the principal taken from a header instead of a token. */
async function build(service: Partial<SessionService>, scopedAuthEnabled = false, handoff: Partial<SessionHandoff> = {}): Promise<void> {
  app = Fastify();
  app.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    if (!evaluateRouteAuth(request.principal, request).allowed && scopedAuthEnabled) return reply.status(403).send({ error: 'operator_required' });
  });
  await app.register(sessionRoutes, { transcript: {} as SessionTranscript, handoff: handoff as SessionHandoff, adoption: {} as AdoptWindow, sessionService: service as SessionService, forks: {} as SessionForks });
}

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('the conversation routes', () => {
  it.each([true, false])('are for the operator only (scoped=%s)', async (scoped) => {
    const send = vi.fn();
    await build({ send, list: () => [] }, scoped);
    for (const who of ['task7', 'agent']) {
      expect((await app.inject({ method: 'GET', url: '/api/sessions', headers: { 'x-who': who } })).statusCode).toBe(403);
      const sent = await app.inject({ method: 'POST', url: '/api/sessions/1/turns', headers: { 'x-who': who }, payload: { id: ID, text: 'x' } });
      expect(sent.statusCode).toBe(403);
    }
    expect(send).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'GET', url: '/api/sessions' })).statusCode).toBe(200);
  });

  it('answer 409, not an error of the hub, when the machine has no room for one more', async () => {
    const status = { ok: false, memAvailablePercent: 47, loadPerCore: 2.07, memAvailablePercentMin: 10, loadPerCoreMax: 2, skipped: null, reasons: [] };
    await build({ send: async () => { throw new ResourceExhaustedError('local', status); } });
    const sent = await app.inject({ method: 'POST', url: '/api/sessions/1/turns', payload: { id: ID, text: 'x' } });
    expect(sent.statusCode).toBe(409);
    expect(sent.json()).toMatchObject({ error: 'insufficient_resources', resources: { loadPerCore: 2.07 } });
  });

  it('check what is sent before the service sees it', async () => {
    const create = vi.fn();
    await build({ create });
    for (const payload of [
      { projectId: 1, serverName: 'local', model: '--dangerous' },
      { projectId: 1, serverName: 'local', permissionMode: 'auto' },
      { projectId: '1', serverName: 'local' },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/api/sessions', payload });
      expect(response.json()).toMatchObject({ code: 'invalid_request' });
    }
    expect(create).not.toHaveBeenCalled();
  });

  it('answer a refusal with its status, code and folder, and default to no permission prompts', async () => {
    const create = vi.fn(async () => { throw new SessionError(409, 'trust_required', 'not trusted', { path: '/p' }); });
    await build({ create });
    const response = await app.inject({ method: 'POST', url: '/api/sessions', payload: { projectId: 1, serverName: 'local' } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'not trusted', code: 'trust_required', path: '/p' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'bypassPermissions', cwd: null }));
  });
});

describe('the routes between the chat and a terminal', () => {
  it('are for the operator only, and pass what the user chose', async () => {
    const toTerminal = vi.fn(async () => ({ windowId: 4 }));
    const toChat = vi.fn(async () => { throw new SessionError(409, 'conversation_changed', 'x', { harnessSessionId: ID }); });
    await build({}, false, { toTerminal, toChat });
    for (const url of ['/api/sessions/1/terminal', '/api/sessions/1/chat']) {
      expect((await app.inject({ method: 'POST', url, headers: { 'x-who': 'task7' }, payload: {} })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'POST', url: '/api/sessions/1/terminal' })).json()).toEqual({ windowId: 4 });
    const back = await app.inject({ method: 'POST', url: '/api/sessions/1/chat', payload: { end: true, conversation: 'terminal' } });
    expect(back.json()).toEqual({ error: 'x', code: 'conversation_changed', harnessSessionId: ID });
    expect(toChat).toHaveBeenCalledWith(1, { end: true, endSeen: null, conversation: 'terminal', seen: null });
  });
});
