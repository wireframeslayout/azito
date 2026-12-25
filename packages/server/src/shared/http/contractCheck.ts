import type { FastifyInstance, FastifyRequest } from 'fastify';
import { apiErrorSchema, contract, type ContractKey, type RouteDefinition } from '@azito/contract';

export interface ContractViolation {
  route: ContractKey;
  part: 'params' | 'query' | 'body' | 'response';
  status: number;
  /** Paths and issue codes only: never a value, which may be a secret. */
  issues: string[];
}

interface Schema {
  safeParse(value: unknown): { success: boolean; error?: { issues: { path: PropertyKey[]; code?: string }[] } };
}

/** Errors any route may answer with from a layer above it. */
const COMMON_STATUSES = [401, 403, 500];

function responseSchema(route: RouteDefinition, status: number): Schema | null {
  if (status < 300) return route.response;
  return route.errors?.[status] ?? (COMMON_STATUSES.includes(status) ? apiErrorSchema : null);
}

function partsToCheck(route: RouteDefinition, request: FastifyRequest, status: number, body: unknown) {
  const expected = responseSchema(route, status);
  const response = { part: 'response' as const, schema: expected, value: body };
  // Input is held against the contract only when the route accepted it: a request it refused may be anything.
  if (status >= 300) return [response];
  return [
    response,
    { part: 'params' as const, schema: route.params ?? null, value: request.params },
    { part: 'query' as const, schema: route.query ?? null, value: request.query },
    { part: 'body' as const, schema: route.body ?? null, value: request.body },
  ].filter((entry) => entry.part === 'response' || entry.schema !== null);
}

function findViolations(key: ContractKey, request: FastifyRequest, status: number, body: unknown): ContractViolation[] {
  return partsToCheck(contract[key], request, status, body).flatMap(({ part, schema, value }) => {
    if (!schema) return [{ route: key, part, status, issues: ['undeclared_status'] }];
    const result = schema.safeParse(value);
    if (result.success) return [];
    const issues = result.error?.issues.map((i) => `${i.path.join('.')}: ${i.code}`) ?? [];
    return [{ route: key, part, status, issues }];
  });
}

/**
 * For tests and development only: holds what the contracted routes accept and answer against the contract and reports the
 * differences. It never changes an answer. Install before the routes are registered.
 */
export function installContractCheck(app: FastifyInstance, report: (violation: ContractViolation) => void): void {
  app.addHook('preSerialization', async (request, reply, payload) => {
    const key = request.routeOptions.config.contract;
    if (key) {
      // What goes on the wire, not the object in memory (dates, class instances).
      const body: unknown = JSON.parse(JSON.stringify(payload));
      for (const violation of findViolations(key, request, reply.statusCode, body)) report(violation);
    }
    return payload;
  });
}
