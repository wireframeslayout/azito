import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { installContractCheck, type ContractViolation } from './contractCheck';
import { registerRoute } from './registerRoute';

let app: FastifyInstance;
afterEach(() => app.close());

function build(answer: unknown, status = 200) {
  app = Fastify();
  const violations: ContractViolation[] = [];
  installContractCheck(app, (violation) => violations.push(violation));
  registerRoute(app, 'GET /api/chat-commands', async (_request, reply) => reply.status(status).send(answer));
  return violations;
}
const get = (url = '/api/chat-commands?worker_type=claude') => app.inject({ method: 'GET', url });

describe('installContractCheck', () => {
  it('is silent for an answer the contract describes, extra fields included', async () => {
    const violations = build({ commands: [], extra: 1 });
    await get('/api/chat-commands?worker_type=claude&other=1');
    expect(violations).toEqual([]);
  });

  it('reports a response that differs, without changing it or quoting values', async () => {
    const violations = build({ commands: 'secret-value' });
    const res = await get();
    expect([res.statusCode, res.json()]).toEqual([200, { commands: 'secret-value' }]);
    expect(violations).toEqual([{ route: 'GET /api/chat-commands', part: 'response', status: 200, issues: ['commands: invalid_type'] }]);
  });

  it('reports an accepted input the contract does not describe', async () => {
    const violations = build({ commands: [] });
    await get('/api/chat-commands');
    expect(violations.map((v) => v.part)).toEqual(['query']);
  });

  it('holds an error answer against the declared errors and ignores what was sent', async () => {
    const violations = build({ error: 'no' }, 400);
    await get('/api/chat-commands');
    expect(violations).toEqual([]);
  });

  it('reports an error status the contract does not declare', async () => {
    const violations = build({ error: 'no' }, 409);
    await get();
    expect(violations.map((v) => v.issues)).toEqual([['undeclared_status']]);
  });
});
