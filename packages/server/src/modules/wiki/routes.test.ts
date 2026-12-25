import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mapAppError } from '../../app/mapAppError';
import { installContractCheck, type ContractViolation } from '../../shared/http/contractCheck';
import type { Principal } from '../../shared/auth/Principal';
import wikiRoutes from './routes';
import { createFixture, type WikiFixture } from './testing/wikiFixture';

let fx: WikiFixture;
let app: FastifyInstance;
let principal: Principal;
/** Differences between what the routes answer and what the contract says. */
let violations: ContractViolation[];

beforeEach(async () => {
  fx = createFixture();
  principal = { class: 'operator' };
  app = Fastify();
  violations = [];
  installContractCheck(app, (violation) => violations.push(violation));
  app.setErrorHandler((err, _request, reply) => {
    const mapped = mapAppError(err);
    return mapped ? reply.status(mapped.status).send(mapped.body) : reply.send(err);
  });
  app.addHook('onRequest', async (request) => { request.principal = principal; });
  await app.register(wikiRoutes, { wiki: fx.wiki });
});
afterEach(async () => {
  await app.close();
  await fx.dispose();
  expect(violations).toEqual([]);
});

const body = { scope: { type: 'project', projectId: 1 }, pageId: 'ports', title: 'Ports', kind: 'fact', source: 'docs', body: 'a\r\n', conflict: 'none', provenance: { by: 'me', source: 'docs' } };

describe('wiki routes', () => {
  it('proposes, shows the difference, applies, searches, lists the history and reverts', async () => {
    const made = await app.inject({ method: 'POST', url: '/api/wiki/proposals', payload: body });
    expect(made.statusCode).toBe(201);
    const { proposalId } = made.json();
    expect((await app.inject(`/api/wiki/proposals/${proposalId}`)).json().diff).toContainEqual({ type: 'add', text: 'a' });
    const applied = (await app.inject({ method: 'POST', url: `/api/wiki/proposals/${proposalId}/apply`, payload: { revision: 1 } })).json();
    const page = (await app.inject('/api/wiki/pages/ports?projectId=1')).json();
    expect(page).toMatchObject({ title: 'Ports', body: 'a\n' });
    const review = (version: string) => app.inject({ method: 'POST', url: '/api/wiki/pages/ports/review?projectId=1', payload: { version } });
    expect((await review('old')).statusCode).toBe(409);
    expect((await review(page.version)).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/wiki/pages/ports/review?projectId=1' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/wiki/pages/ports/revert-to-seen?projectId=1', payload: { version: page.version } })).statusCode).toBe(409);
    expect((await app.inject('/api/wiki/search?q=ports')).json()).toHaveLength(1);
    expect((await app.inject('/api/wiki/history')).json()).toHaveLength(2);
    expect((await app.inject({ method: 'POST', url: `/api/wiki/operations/${applied.operationId}/revert` })).statusCode).toBe(200);
    expect((await app.inject('/api/wiki/pages')).json()).toEqual([]);
  });

  it.each<[string, object, string]>([
    ['a title with a line break', { title: 'a\nlocked: true' }, 'invalid_input'],
    ['a source with a line break', { source: 'a\r\nauto_updated: true' }, 'invalid_input'],
    ['an unknown kind', { kind: 'note' }, 'invalid_request'],
    ['no provenance', { provenance: undefined }, 'invalid_request'],
    ['no word on conflicts', { conflict: undefined }, 'invalid_request'],
  ])('answers 400 to %s', async (_name, overrides, code) => {
    const res = await app.inject({ method: 'POST', url: '/api/wiki/proposals', payload: { ...body, ...overrides } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe(code);
  });

  it.each(['../../etc', '..%2F..%2Fx', 'con'])('does not read outside the pages (%s)', async (pageId) => {
    expect((await app.inject(`/api/wiki/pages/${encodeURIComponent(pageId)}`)).statusCode).toBe(404);
  });

  it('refuses a search with a NUL', async () => {
    expect((await app.inject('/api/wiki/search?q=abc%00')).statusCode).toBe(400);
  });

  it('answers as the contract says on every other route', async () => {
    const provenance = body.provenance;
    await app.inject({ method: 'POST', url: '/api/wiki/proposals', payload: body });
    await app.inject({ method: 'POST', url: '/api/wiki/proposals/1/apply', payload: { revision: 1 } });
    const { version } = (await app.inject('/api/wiki/pages/ports?projectId=1')).json();
    await app.inject({ method: 'POST', url: '/api/wiki/proposals', payload: { ...body, baseVersion: version, body: 'a\nb \n', provenance } });
    for (const url of ['/api/wiki/status', '/api/wiki/pages?projectId=1', '/api/wiki/pages/ports?projectId=1', '/api/wiki/search?q=ports&limit=5', '/api/wiki/proposals', '/api/wiki/proposals/2', '/api/wiki/history?projectId=1']) {
      expect((await app.inject(url)).statusCode).toBe(200);
    }
    const revert = await app.inject({ method: 'POST', url: '/api/wiki/pages/ports/revert-to-seen?projectId=1', payload: { version: (await app.inject('/api/wiki/pages/ports?projectId=1')).json().version } });
    expect(revert.statusCode).toBe(200);
    await app.inject({ method: 'POST', url: '/api/wiki/proposals', payload: { ...body, pageId: 'other', title: 'Other' } });
    expect((await app.inject({ method: 'POST', url: '/api/wiki/proposals/3/reject' })).statusCode).toBe(200);
  });

  it('reads and writes the settings', async () => {
    expect((await app.inject('/api/wiki/settings')).json()).toEqual({ autoApplyEnabled: true, autoApplyMaxLines: 10 });
    const res = await app.inject({ method: 'PUT', url: '/api/wiki/settings', payload: { autoApplyEnabled: false, autoApplyMaxLines: 3 } });
    expect(res.json()).toEqual({ autoApplyEnabled: false, autoApplyMaxLines: 3 });
  });

  it('refuses a task token', async () => {
    principal = { class: 'task', id: 1 };
    for (const url of ['/api/wiki/pages', '/api/wiki/search?q=a', '/api/wiki/settings']) {
      expect((await app.inject(url)).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'POST', url: '/api/wiki/proposals', payload: body })).statusCode).toBe(403);
  });
});
