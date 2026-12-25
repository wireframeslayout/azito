import type { z } from 'zod';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** `<METHOD> <Fastify path>`: the one place a route's method and path are written. */
export type RouteKey = `${HttpMethod} /${string}`;

/** Who may call a route besides the operator (the server's `RouteAuthRequirement` without its request condition). */
export interface RouteAccess {
  classes: ('operator' | 'task' | 'trigger' | 'runtime' | 'agent')[];
  operation: string;
}

/**
 * One route. The input schemas describe what the route accepts; they are NOT run against a request (the handler keeps its
 * own checks), so a schema must never be read as a reason to refuse an input. See docs/en/api-contract.md.
 */
export interface RouteDefinition {
  summary: string;
  /** Path parameters; the keys are the `:name` segments of the path. */
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Body of a 2xx answer. */
  response: z.ZodType;
  /** Bodies of the error answers the route itself sends, by status. */
  errors?: Record<number, z.ZodType>;
  /** Not set: the operator only (the hub's default). */
  access?: RouteAccess;
}

export function parseRouteKey(key: RouteKey): { method: HttpMethod; path: string } {
  const space = key.indexOf(' ');
  return { method: key.slice(0, space) as HttpMethod, path: key.slice(space + 1) };
}
