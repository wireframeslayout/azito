import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiErrorSchema, contract, invalidRequestSchema, successStatuses, type ContractKey, type RouteDefinition } from '@azito/contract';
import { issuesOfValue, type Schema } from './contractIssues';

export interface ContractViolation {
  route: ContractKey;
  part: 'params' | 'query' | 'body' | 'response';
  status: number;
  /** Paths and issue codes only: never a value, which may be a secret. */
  issues: string[];
}

/** Errors any route may answer with from a layer above it. */
const COMMON_STATUSES = [401, 403, 406, 413, 415, 500, 501, 503];

interface Sent {
  status: number;
  contentType: string;
  payload: unknown;
}

const isEmpty = (payload: unknown) => payload === undefined || payload === null || payload === '';

/** `null`: the status carries no body; `undefined`: the contract does not declare the status. */
function errorSchema(route: RouteDefinition, status: number): Schema | null | undefined {
  const declared = route.errors?.[status];
  if (route.validateInput && status === 400) return declared ? { safeParse: (v) => firstSuccess([invalidRequestSchema, declared], v) } : invalidRequestSchema;
  if (declared !== undefined) return declared;
  if (COMMON_STATUSES.includes(status)) return route.otherErrors ?? apiErrorSchema;
  return route.otherErrors;
}

function firstSuccess(schemas: Schema[], value: unknown) {
  const results = schemas.map((schema) => schema.safeParse(value));
  return results.find((result) => result.success) ?? results[0];
}

/** A JSON answer must be JSON on the wire too: a string, a Buffer or a stream sent in its place is not. */
function jsonIssues(schema: Schema, { contentType, payload }: Sent, lost: string | undefined): string[] {
  if (!(typeof payload === 'string' || Buffer.isBuffer(payload)) || !contentType.includes('application/json')) return ['not_json'];
  let value: unknown;
  try {
    value = JSON.parse(payload.toString());
  } catch {
    return ['not_json'];
  }
  return issuesOfValue(schema, value, lost);
}

function responseIssues(route: RouteDefinition, sent: Sent): string[] {
  const failed = sent.status >= 300;
  if (!failed && !successStatuses(route).includes(sent.status)) return ['undeclared_status'];
  const schema = failed ? errorSchema(route, sent.status) : route.response;
  if (schema === undefined && failed) return ['undeclared_status'];
  if (schema === null || (!failed && route.responseType === 'empty')) return isEmpty(sent.payload) ? [] : ['unexpected_body'];
  // A file, a string or an event stream has no body schema to hold it against.
  if (!schema || (!failed && route.responseType && route.responseType !== 'json')) return [];
  // An error of a layer above the route (mapAppError) carries its own extra fields: only its common shape is checked.
  const fromAbove = failed && route.errors?.[sent.status] === undefined && COMMON_STATUSES.includes(sent.status);
  return jsonIssues(schema, sent, fromAbove ? undefined : 'undocumented');
}

/** Input is held against the contract only when the route accepted it: a request it refused may be anything. */
function inputViolations(key: ContractKey, request: FastifyRequest, status: number): ContractViolation[] {
  const route: RouteDefinition = contract[key];
  const parts = [
    ['params', route.params, request.params],
    ['query', route.query, request.query],
    ['body', route.bodyType ? undefined : route.body, request.body],
  ] as const;
  return parts.flatMap(([part, schema, value]) => {
    const issues = schema ? issuesOfValue(schema, value) : [];
    return issues.length ? [{ route: key, part, status, issues }] : [];
  });
}

function findViolations(key: ContractKey, request: FastifyRequest, reply: FastifyReply, payload: unknown): ContractViolation[] {
  const sent: Sent = { status: reply.statusCode, contentType: String(reply.getHeader('content-type') ?? ''), payload };
  const issues = responseIssues(contract[key], sent);
  const response = issues.length ? [{ route: key, part: 'response' as const, status: sent.status, issues }] : [];
  return sent.status < 300 ? [...response, ...inputViolations(key, request, sent.status)] : response;
}

/**
 * For tests and development only: holds what the contracted routes accept and send against the contract and reports the
 * differences, fields the contract forgot included. It never changes an answer. Install before the routes are registered.
 */
export function installContractCheck(app: FastifyInstance, report: (violation: ContractViolation) => void): void {
  app.addHook('onSend', async (request, reply, payload) => {
    const key = request.routeOptions.config.contract;
    // A HEAD that Fastify adds to a GET sends no body.
    if (key && request.method !== 'HEAD') {
      for (const violation of findViolations(key, request, reply, payload)) report(violation);
    }
    return payload;
  });
}
