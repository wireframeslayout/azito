import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { InvalidRequest, RouteDefinition } from '@azito/contract';

function issuesOf(definition: RouteDefinition, request: FastifyRequest): InvalidRequest['issues'] {
  // A multipart or raw body is read by the handler, not parsed before it.
  const parts = [
    ['params', definition.params, request.params],
    ['query', definition.query, request.query],
    ['body', definition.bodyType ? undefined : definition.body, request.body],
  ] as const;
  return parts.flatMap(([part, schema, value]) => {
    const result = schema?.safeParse(value);
    if (!result || result.success) return [];
    return result.error.issues.map((issue) => ({ path: [part, ...issue.path].join('.'), code: issue.code }));
  });
}

/** The refusal of a route with `validateInput`: 400 `invalid_request`, naming fields only. The values are not replaced. */
export function validateInput(definition: RouteDefinition): preHandlerAsyncHookHandler {
  return async (request, reply) => {
    const issues = issuesOf(definition, request);
    if (issues.length === 0) return;
    const body: InvalidRequest = { error: 'Invalid request', code: 'invalid_request', issues };
    return reply.status(400).send(body);
  };
}
