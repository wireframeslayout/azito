import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { Readable } from 'node:stream';
import {
  contract, parseRouteKey, routeAccess,
  type ContractKey, type RouteAccess, type RouteDefinition, type RouteParams, type RouteQuery, type RouteResponse,
} from '@azito/contract';
import type { RouteAuthRequirement } from '../auth/routeAuth';
import { validateInput } from './validateInput';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The contract entry this route was registered from (see registerRoute). */
    contract?: ContractKey;
  }
}

type Definition<K extends ContractKey> = (typeof contract)[K];
type Validated<K extends ContractKey> = Definition<K> extends { validateInput: true } ? true : false;

/**
 * What a handler may rely on. Path parameters, which the router guarantees; for a route with `validateInput` also the query
 * and the body. Otherwise nothing has checked them, so a query field may be missing (or repeated) and the body is unknown:
 * the handler keeps its own checks.
 */
export interface ContractRequest<K extends ContractKey> {
  Params: RouteParams<K>;
  Querystring: Validated<K> extends true ? RouteQuery<K> : Partial<RouteQuery<K>>;
  Body: Validated<K> extends true ? Definition<K> extends { body: { _zod: { input: infer B } } } ? B : unknown : unknown;
}

type Answer<K extends ContractKey> =
  Definition<K> extends { responseType: 'binary' | 'text' } ? string | Buffer | Readable
    : Definition<K> extends { responseType: 'empty' | 'event-stream' } ? void
      : RouteResponse<K>;

export type ContractHandler<K extends ContractKey> = (
  request: FastifyRequest<ContractRequest<K>>,
  reply: FastifyReply,
) => Promise<Answer<K> | FastifyReply>;

/** What the contract cannot say, because it is server code. The same as the options of `fastify.get()` and friends. */
export interface RouteServerOptions {
  preHandler?: preHandlerAsyncHookHandler | preHandlerAsyncHookHandler[];
  bodyLimit?: number;
}

/** A route whose task access is `conditional` cannot be registered without its condition; no other route takes one. */
type OptionsArg<K extends ContractKey> =
  (typeof routeAccess)[K] extends { task: { conditional: true } }
    ? [options: RouteServerOptions & { condition: NonNullable<RouteAuthRequirement['condition']> }]
    : [options?: RouteServerOptions & { condition?: never }];

type AnyOptions = RouteServerOptions & { condition?: RouteAuthRequirement['condition'] };

function definitionOf(key: ContractKey): RouteDefinition {
  const definition = contract[key] as RouteDefinition | undefined;
  if (!definition) throw new Error(`${key} is not in the contract (is @azito/contract built? npm run build -w packages/contract)`);
  return definition;
}

/** The auth declaration of a route, from its access line: set only where a task key or a `read` client is let in by it. */
function authOf(key: ContractKey, condition: AnyOptions['condition']): RouteAuthRequirement | undefined {
  const access = (routeAccess as Record<string, RouteAccess>)[key];
  if (!access) throw new Error(`${key} has no line in the route access list (packages/contract/src/access.ts)`);
  if (access.who === 'session-key') return { classes: ['session'], operation: 'mcp' };
  const task = access.who === 'operator' ? access.task : undefined;
  const client = access.who === 'operator' ? access.client : undefined;
  if (Boolean(task?.conditional) !== Boolean(condition)) {
    throw new Error(`${key}: a conditional task access and a request condition go together`);
  }
  if (task && client) throw new Error(`${key}: one declared access per route`);
  if (client) return { classes: ['client'], operation: client.operation };
  if (!task) return undefined;
  return { classes: ['task'], operation: task.operation, ...(condition && { condition }) };
}

/**
 * Registers a route from its contract entry: method and path come from the contract, who may call it from the access list. No schema is handed to
 * Fastify, so nothing is coerced or stripped; only a route with `validateInput` refuses what the contract does not allow.
 */
export function registerRoute<K extends ContractKey>(
  fastify: FastifyInstance,
  key: K,
  handler: ContractHandler<K>,
  ...[options]: OptionsArg<K>
): void {
  const definition = definitionOf(key);
  const { method, path } = parseRouteKey(key);
  const { condition, preHandler, bodyLimit }: AnyOptions = options ?? {};
  const auth = authOf(key, condition);
  // The checks run after the caller's own (who may call comes first: no 400 for someone who gets a 403).
  const preHandlers = [...[preHandler ?? []].flat(), ...(definition.validateInput ? [validateInput(definition)] : [])];
  fastify.route<ContractRequest<K>>({
    method,
    url: path,
    config: { contract: key, ...(auth && { auth }) },
    ...(preHandlers.length && { preHandler: preHandlers }),
    ...(bodyLimit && { bodyLimit }),
    handler,
  });
}
