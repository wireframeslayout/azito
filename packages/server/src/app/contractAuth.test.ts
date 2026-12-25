// The example for moving a guarded route onto the contract (#772): who may call it, per principal and request, written
// down BEFORE the move and unchanged by it. Losing a condition or a preHandler on the way turns a 403 into something else.
import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import phasePromptsRoutes, { type PhasePromptsRouteOptions } from '../modules/prompt/routes';
import windowAttachmentRoutes, { type WindowAttachmentRouteOptions } from '../modules/windows/windowAttachmentRoutes';
import { AttachmentError } from '../modules/windows/AttachmentError';
import { evaluateRouteAuth } from '../shared/auth/routeAuth';
import type { Principal } from '../shared/auth/Principal';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  task7: { class: 'task', id: 7 },
  agent: { class: 'agent' },
};

let app: FastifyInstance;
afterEach(() => app.close());

/** buildServer's decision, with the principal taken from a header instead of a token. */
async function build(scopedAuthEnabled: boolean) {
  app = Fastify();
  app.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[request.headers['x-who'] as string];
    const { allowed } = evaluateRouteAuth(request.principal, request);
    if (!allowed && scopedAuthEnabled) return reply.status(403).send({ error: 'operator_required' });
  });
  await app.register(phasePromptsRoutes, {
    unitTypeLoader: { getOrThrow: () => ({ phases: [] }) },
    sidekickLoader: {},
    renderSkillPromptUseCase: {},
  } as unknown as PhasePromptsRouteOptions);
  await app.register(windowAttachmentRoutes, {
    attachmentService: { resolveTarget: () => { throw new AttachmentError('window_not_found'); } },
  } as unknown as WindowAttachmentRouteOptions);
}

async function statuses(method: 'GET' | 'POST', url: string) {
  const entries = await Promise.all(Object.keys(PRINCIPALS).map(async (who) =>
    [who, (await app.inject({ method, url, headers: { 'x-who': who } })).statusCode]));
  return Object.fromEntries(entries);
}

describe('GET /api/phase-prompts/:phase (a task only for its own render)', () => {
  // 404: let through to the handler, which knows no phase here.
  it.each([
    ['its own render', '?render=skill&task_id=7', { operator: 404, task7: 404, agent: 403 }],
    ['another task', '?render=skill&task_id=8', { operator: 404, task7: 403, agent: 403 }],
    ['no task_id', '?render=skill', { operator: 404, task7: 403, agent: 403 }],
    ['no render', '?task_id=7', { operator: 404, task7: 403, agent: 403 }],
  ])('scoped, %s', async (_name, query, expected) => {
    await build(true);
    expect(await statuses('GET', `/api/phase-prompts/x${query}`)).toEqual(expected);
  });
});

describe('POST /api/windows/:id/attachments (the operator only, compat mode included)', () => {
  it.each([true, false])('scoped=%s', async (scoped) => {
    await build(scoped);
    expect(await statuses('POST', '/api/windows/1/attachments')).toEqual({ operator: 404, task7: 403, agent: 403 });
  });
});
