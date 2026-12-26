import { describe, it, expect, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { installContractCheck, type ContractViolation } from './contractCheck';
import { registerRoute } from './registerRoute';

// These tests break the contract on purpose: the setup that fails a test for that stays out.
vi.unmock('./registerRoute');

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
  it('is silent for an answer the contract describes, an extra query key included', async () => {
    const violations = build({ commands: [] });
    await get('/api/chat-commands?worker_type=claude&other=1');
    expect(violations).toEqual([]);
  });

  it('reports a response that differs, without changing it or quoting values', async () => {
    const violations = build({ commands: 'secret-value' });
    const res = await get();
    expect([res.statusCode, res.json()]).toEqual([200, { commands: 'secret-value' }]);
    expect(violations).toEqual([{ route: 'GET /api/chat-commands', part: 'response', status: 200, issues: ['commands: invalid_type'] }]);
  });

  it('reports the fields the contract forgot, once per path, without their values', async () => {
    const command = { name: 'a', description: 'd', agentTypes: ['claude'], type: 'text' };
    const violations = build({ commands: [{ ...command, hidden: 1 }, { ...command, hidden: 2 }], extra: 'v' });
    await get();
    expect(violations.map((v) => v.issues)).toEqual([['commands.*.hidden: undocumented', 'extra: undocumented']]);
  });

  it('is silent for a refused permission', async () => {
    const violations = build({ error: 'operator_required', operation: 'windows.attachment' }, 403);
    await get();
    expect(violations).toEqual([]);
  });

  it('reports a body where the contract says there is none', async () => {
    app = Fastify();
    const violations: ContractViolation[] = [];
    installContractCheck(app, (violation) => violations.push(violation));
    registerRoute(app, 'GET /api/media/*', async (_request, reply) => reply.status(416).send({ unexpected: 'body' } as never));
    await get('/api/media/x');
    expect(violations.map((v) => v.issues)).toEqual([['unexpected_body']]);
  });

  it.each([
    ['a string', 'oops'],
    ['a string of JSON sent as text', '{"commands":[]}'],
    ['a Buffer', Buffer.from('{"commands":[]}')],
  ])('reports %s sent where JSON is promised', async (_name, answer) => {
    const violations = build(answer);
    await get();
    expect(violations.map((v) => v.issues)).toEqual([['not_json']]);
  });

  it('reports a success status the contract does not declare', async () => {
    const violations = build({ commands: [] }, 201);
    await get();
    expect(violations.map((v) => v.issues)).toEqual([['undeclared_status']]);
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
