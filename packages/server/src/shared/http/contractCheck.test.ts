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
  registerRoute(app, 'GET /api/transcripts/resolve-window', async (_request, reply) => reply.status(status).send(answer));
  return violations;
}
const get = (url = '/api/transcripts/resolve-window?windowId=w1') => app.inject({ method: 'GET', url });

describe('installContractCheck', () => {
  it('is silent for an answer the contract describes, an extra query key included', async () => {
    const violations = build({ resolved: false, agentDetected: false });
    await get('/api/transcripts/resolve-window?windowId=w1&other=1');
    expect(violations).toEqual([]);
  });

  it('reports a response that differs, without changing it or quoting values', async () => {
    const violations = build({ resolved: 'secret-value', agentDetected: false });
    const res = await get();
    expect([res.statusCode, res.json()]).toEqual([200, { resolved: 'secret-value', agentDetected: false }]);
    expect(violations).toEqual([{ route: 'GET /api/transcripts/resolve-window', part: 'response', status: 200, issues: ['resolved: invalid_type'] }]);
  });

  it('reports the fields the contract forgot, once per path, without their values', async () => {
    app = Fastify();
    const violations: ContractViolation[] = [];
    installContractCheck(app, (violation) => violations.push(violation));
    const candidate = { trigger: '/', kind: 'command', name: 'a', insert: '/a' };
    registerRoute(app, 'GET /api/input-candidates', async (_request, reply) => reply.status(200).send({
      candidates: [{ ...candidate, hidden: 1 }, { ...candidate, name: 'b', insert: '/b', hidden: 2 }],
      state: 'ready',
      extra: 'v',
    }));
    await get('/api/input-candidates');
    expect(violations.map((v) => v.issues)).toEqual([['candidates.*.hidden: undocumented', 'extra: undocumented']]);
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
    ['a string of JSON sent as text', '{"resolved":false,"agentDetected":false}'],
    ['a Buffer', Buffer.from('{"resolved":false,"agentDetected":false}')],
  ])('reports %s sent where JSON is promised', async (_name, answer) => {
    const violations = build(answer);
    await get();
    expect(violations.map((v) => v.issues)).toEqual([['not_json']]);
  });

  it('reports a success status the contract does not declare', async () => {
    const violations = build({ resolved: false, agentDetected: false }, 201);
    await get();
    expect(violations.map((v) => v.issues)).toEqual([['undeclared_status']]);
  });

  it('reports an accepted input the contract does not describe', async () => {
    const violations = build({ resolved: false, agentDetected: false });
    await get('/api/transcripts/resolve-window');
    expect(violations.map((v) => v.part)).toEqual(['query']);
  });

  it('holds an error answer against the declared errors and ignores what was sent', async () => {
    const violations = build({ error: 'no' }, 400);
    await get('/api/transcripts/resolve-window');
    expect(violations).toEqual([]);
  });

  it('reports an error status the contract does not declare', async () => {
    const violations = build({ error: 'no' }, 409);
    await get();
    expect(violations.map((v) => v.issues)).toEqual([['undeclared_status']]);
  });
});
