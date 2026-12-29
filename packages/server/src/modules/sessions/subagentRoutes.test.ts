import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateRouteAuth } from '../../shared/auth/routeAuth';
import type { Principal } from '../../shared/auth/Principal';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { TranscriptSource } from '../transcripts/sources/TranscriptSource';
import { SessionError } from './Session';
import subagentRoutes, { type SubagentRouteOptions } from './subagentRoutes';

const PRINCIPALS: Record<string, Principal> = { operator: { class: 'operator' }, task7: { class: 'task', id: 7 } };
const RECORD = { harness: 'claude', harnessSessionId: '0f8fad5b-d9cb-469f-a165-70867728950e', serverName: 'box', configDir: '/cfg' };
const EMPTY = { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false };

let app: FastifyInstance;
afterEach(() => app.close());

async function build(source: Partial<TranscriptSource> | null, over: Partial<SubagentRouteOptions> = {}) {
  const forServer = vi.fn(() => (source === null ? null : [{ agentType: 'claude', ...source } as TranscriptSource]));
  app = Fastify();
  app.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    if (!evaluateRouteAuth(request.principal, request).allowed) return reply.status(403).send({ error: 'operator_required' });
  });
  await app.register(subagentRoutes, {
    sessionService: { transcriptOf: () => RECORD },
    serverRepo: { findByName: (name) => (name === 'box' ? { name, type: 'agent' } as never : null) },
    sourceProvider: { forServer, forConversation: () => null, readAttachment: async () => null },
    ...over,
  });
  return forServer;
}

const get = (url: string, who = 'operator') => app.inject({ method: 'GET', url, headers: { 'x-who': who } });

describe('the subagent routes of a headless conversation', () => {
  it('read the conversation the hub has on record, on its machine', async () => {
    const listSubagents = vi.fn(async () => []);
    const readSubagent = vi.fn(async () => EMPTY);
    const forServer = await build({ listSubagents, readSubagent });
    expect((await get('/api/sessions/3/subagents?sessionId=other')).json()).toEqual({ sessionId: RECORD.harnessSessionId, subagents: [] });
    expect((await get('/api/sessions/3/subagents/a1/entries?offset=4')).json()).toEqual(EMPTY);
    expect(listSubagents).toHaveBeenCalledWith(RECORD.harnessSessionId);
    expect(readSubagent).toHaveBeenCalledWith(RECORD.harnessSessionId, 'a1', 4, undefined);
    expect(forServer).toHaveBeenCalledWith(expect.objectContaining({ name: 'box' }), '/cfg');
  });

  it('have no subagents before claude has written the conversation, and no child that is not there', async () => {
    await build({ listSubagents: async () => null, readSubagent: async () => null });
    expect((await get('/api/sessions/3/subagents')).json()).toMatchObject({ subagents: [] });
    expect((await get('/api/sessions/3/subagents/a1/entries')).statusCode).toBe(404);
  });

  it('are for the operator only', async () => {
    const listSubagents = vi.fn(async () => []);
    await build({ listSubagents, readSubagent: async () => null });
    expect((await get('/api/sessions/3/subagents', 'task7')).statusCode).toBe(403);
    expect((await get('/api/sessions/3/subagents/a1/entries', 'task7')).statusCode).toBe(403);
    expect(listSubagents).not.toHaveBeenCalled();
  });

  it('say why they cannot be read', async () => {
    await build(null);
    expect((await get('/api/sessions/3/subagents')).json()).toEqual({ error: 'unsupported_server' });
    await app.close();
    await build({ listSubagents: async () => { throw new AgentUnreachableError('box', 'unreachable'); }, readSubagent: async () => null });
    expect((await get('/api/sessions/3/subagents')).statusCode).toBe(503);
    await app.close();
    await build({}, { sessionService: { transcriptOf: () => { throw new SessionError(404, 'session_not_found', 'No such conversation'); } } });
    expect((await get('/api/sessions/3/subagents')).statusCode).toBe(404);
    await app.close();
    await build({ listSubagents: async () => [] }, { sessionService: { transcriptOf: () => ({ ...RECORD, harness: 'other' }) } });
    expect((await get('/api/sessions/3/subagents')).json()).toMatchObject({ code: 'harness_unsupported' });
  });

  it('refuse ids and paging the contract does not allow', async () => {
    await build({ listSubagents: async () => [], readSubagent: async () => EMPTY });
    for (const url of ['/api/sessions/x/subagents', '/api/sessions/3/subagents/a.b/entries', '/api/sessions/3/subagents/a1/entries?offset=-1', '/api/sessions/3/subagents/a1/entries?offset=1&before=2']) {
      expect((await get(url)).statusCode, url).toBe(400);
    }
  });
});
