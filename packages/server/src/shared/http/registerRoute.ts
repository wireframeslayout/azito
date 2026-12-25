import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  contract, parseRouteKey,
  type ContractKey, type RouteDefinition, type RouteParams, type RouteQuery, type RouteResponse,
} from '@azito/contract';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The contract entry this route was registered from (see registerRoute). */
    contract?: ContractKey;
  }
}

/**
 * What a handler may rely on: only the path parameters, which the router guarantees. Nothing has checked the query or the
 * body, so a query field may be missing (or repeated) and the body is unknown: the handler keeps its own checks.
 */
export interface ContractRequest<K extends ContractKey> {
  Params: RouteParams<K>;
  Querystring: Partial<RouteQuery<K>>;
  Body: unknown;
}

export type ContractHandler<K extends ContractKey> = (
  request: FastifyRequest<ContractRequest<K>>,
  reply: FastifyReply,
) => Promise<RouteResponse<K> | FastifyReply>;

/**
 * Registers a route from its contract entry: method, path and access come from the contract. No schema is handed to
 * Fastify, so nothing is validated, coerced or stripped that was not before.
 */
export function registerRoute<K extends ContractKey>(fastify: FastifyInstance, key: K, handler: ContractHandler<K>): void {
  const { method, path } = parseRouteKey(key);
  const { access } = contract[key] as RouteDefinition;
  fastify.route<ContractRequest<K>>({
    method,
    url: path,
    config: { contract: key, ...(access && { auth: access }) },
    handler,
  });
}
