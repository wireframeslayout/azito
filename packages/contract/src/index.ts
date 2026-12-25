import type { z } from 'zod';
import type { RouteDefinition } from './route';
import { chatCommandRouteContract } from './routes/chatCommands';
import { healthRouteContract } from './routes/health';
import { notificationRouteContract } from './routes/notifications';
import { serverResourceRouteContract } from './routes/serverResources';

export { apiErrorSchema, type ApiError } from './common';
export { buildOpenApi, renderOpenApi } from './openapi';
export { parseRouteKey, type HttpMethod, type RouteAccess, type RouteDefinition, type RouteKey } from './route';

/** Raised when a change breaks an existing client (adding routes or fields does not). */
export const API_VERSION = 1;

/** Names of optional capabilities a client may look for in `GET /api/health`. A feature adds its name here when it ships. */
export const API_FEATURES: readonly string[] = [];

export const contract = {
  ...healthRouteContract,
  ...chatCommandRouteContract,
  ...notificationRouteContract,
  ...serverResourceRouteContract,
} satisfies Record<string, RouteDefinition>;

export type ContractKey = keyof typeof contract;

type Part<K extends ContractKey, P extends 'params' | 'query' | 'body'> =
  (typeof contract)[K] extends Record<P, infer S extends z.ZodType> ? z.input<S> : never;

export type RouteParams<K extends ContractKey> = Part<K, 'params'>;
export type RouteQuery<K extends ContractKey> = Part<K, 'query'>;
export type RouteBody<K extends ContractKey> = Part<K, 'body'>;
export type RouteResponse<K extends ContractKey> = z.input<(typeof contract)[K]['response']>;
