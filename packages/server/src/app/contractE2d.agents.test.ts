// What the provider, agent catalog and agent signal routes answered before they moved onto the contract (#776). The snapshot
// is from that code. No model is called.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import providersRoutes from '../modules/agents/routes';
import agentSignalRoutes from '../modules/tasks/turns/agentSignalRoutes';
import { AgentSignalService } from '../modules/tasks/turns/AgentSignalService';
import { buildTurnToken } from '../modules/tasks/turns/AgentTurn';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

vi.mock('../modules/llm/LlmClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modules/llm/LlmClient')>()),
  testProvider: async (p: { type: string }) => (p.type === 'openai' ? { valid: true, response: 'ok' } : { valid: false, error: 'no' }),
}));

let app: FastifyInstance;
const rows = new Map<string, Record<string, unknown>>();
const TURN = { id: 1, taskId: 2, unitId: null, nonce: '0'.repeat(32), status: 'running' };

beforeAll(async () => {
  app = Fastify();
  const providerRepo = {
    findAll: () => [...rows.values()],
    findById: (id: string) => rows.get(id) ?? null,
    create: (data: Record<string, unknown> & { id: string }) => {
      if (data.name === 'boom') throw new Error('UNIQUE constraint failed');
      rows.set(data.id, { ...data, createdAt: '2026-01-01 00:00:00' });
    },
    update: (id: string, data: object) => rows.set(id, { ...rows.get(id), ...data }),
    delete: (id: string) => rows.delete(id),
  };
  await app.register(providersRoutes, { providerRepo } as never);
  const turns = { findById: (id: number) => (id === TURN.id ? TURN : undefined), appendEvent: () => {}, markEnded: () => {} };
  const agentSignalService = new AgentSignalService(turns as never, { emitSignal: () => {} } as never, {} as never, { record: () => {} } as never);
  await app.register(agentSignalRoutes, { agentSignalService, verifyToken: () => false, auditLogService: { record: () => {} } } as never);
});
afterAll(() => app.close());

const token = buildTurnToken(TURN);
const CALLS: Call[] = [
  ['GET', '/api/providers'],
  ['POST', '/api/providers', { id: 'a', name: 'A', type: 'openai', api_key: 'sk-abcdefghijkl' }],
  ['POST', '/api/providers', { id: 'b', name: 'B', type: 'anthropic', api_key: 'short', base_url: 'https://api.anthropic.com/v1' }],
  ['POST', '/api/providers', { id: 'c', name: 'C', type: 'openai', base_url: 'https://elsewhere.example/v1' }],
  ['POST', '/api/providers', { id: 'a', name: 'A', type: 'openai' }],
  ['POST', '/api/providers', { id: 'd', name: 'boom', type: 'openai' }],
  ['POST', '/api/providers', { id: 'e', extra: 1 }],
  ['PUT', '/api/providers/a', { name: 'A2' }],
  ['PUT', '/api/providers/a', { base_url: 'https://other.example/v1' }],
  ['PUT', '/api/providers/b', { base_url: '' }],
  ['PUT', '/api/providers/none', {}],
  ['GET', '/api/providers'],
  ['POST', '/api/providers/a/test'],
  ['POST', '/api/providers/b/test'],
  ['POST', '/api/providers/none/test'],
  ['DELETE', '/api/providers/b'],
  ['DELETE', '/api/providers/none'],
  ['GET', '/api/providers/models/openai'],
  ['GET', '/api/providers/models/none'],
  ['GET', '/api/agents'],
  ['GET', '/api/agents?context=subagent'],
  ['GET', '/api/agents?context=worker'],
  ['GET', '/api/agents?context=zz'],
  ['GET', '/api/workers/types'],
  ['GET', '/api/workers/models/claude'],
  ['GET', '/api/workers/models/none'],
  ['POST', '/api/agent-signals', { turnToken: token, type: 'progress' }],
  ['POST', '/api/agent-signals', { turnToken: token, type: 'complete', summary: 's', testFailed: false, output: 'o' }],
  ['POST', '/api/agent-signals', { turnToken: token, type: 'questions', questions: ['q'] }],
  ['POST', '/api/agent-signals', { turnToken: token, type: 'questions' }],
  ['POST', '/api/agent-signals', { turnToken: token, type: 'zz' }],
  ['POST', '/api/agent-signals', { turnToken: 'x', type: 'progress' }],
  ['POST', '/api/agent-signals', { turnToken: buildTurnToken({ ...TURN, id: 9 }), type: 'progress' }],
  ['POST', '/api/agent-signals', { turnToken: buildTurnToken({ ...TURN, taskId: 9 }), type: 'progress' }],
  ['POST', '/api/agent-signals', {}],
];

describe('provider, agent catalog and agent signal routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('treat unusual bodies the same', async () => {
    const calls = [...bodyVariants('POST', '/api/providers'), ...bodyVariants('PUT', '/api/providers/a'), ...bodyVariants('POST', '/api/agent-signals')];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
