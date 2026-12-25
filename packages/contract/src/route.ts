import type { z } from 'zod';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** `<METHOD> <Fastify path>`: the one place a route's method and path are written. The path may end in `*`. */
export type RouteKey = `${HttpMethod} /${string}`;

export type SuccessStatus = 200 | 201 | 202 | 204 | 206;

/** Who may call a route besides the operator (the server's `RouteAuthRequirement` without its request condition). */
export interface RouteAccess {
  /** `client` opens a route to `read` devices too (who it is, a WebSocket ticket); `operator` devices pass without it. */
  classes: ('operator' | 'task' | 'trigger' | 'runtime' | 'agent' | 'client')[];
  operation: string;
  /** The server must give a request condition when it registers the route (e.g. "a task only its own"). */
  conditional?: true;
}

interface RouteCommon {
  summary: string;
  /** Path parameters; the keys are the `:name` segments of the path, and `*` for a wildcard. */
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** How the body is sent. Not set: JSON. */
  bodyType?: 'multipart' | 'raw';
  /** The success status, or each of them. Not set: 200. */
  status?: SuccessStatus | readonly SuccessStatus[];
  /** Bodies of the error answers the route itself sends, by status; `null`: no body. */
  errors?: Record<number, z.ZodType | null>;
  /** The body of an error answer of any other status, for a route that passes another server's status on. */
  otherErrors?: z.ZodType;
  /** Not set: the operator only (the hub's default). */
  access?: RouteAccess;
  /**
   * The route needs no API token: it does its own check (webhook token) or protects nothing (health). It says what the
   * server's hook does (app/apiAuthScope.ts); a test fails when the two differ.
   */
  selfAuthenticated?: true;
  /**
   * A registered client with the `read` scope may call it. It opens nothing by itself: the server's list
   * (shared/auth/clientReadRoutes.ts) does, and a test fails when the two differ.
   */
  clientRead?: true;
  /**
   * The server refuses a request that does not match `params` / `query` / `body` (see `invalidRequestSchema`). For new
   * routes. A route moved onto the contract leaves this out, so it accepts what it accepted before.
   */
  validateInput?: true;
}

/**
 * One route. Unless it says `validateInput`, the input schemas describe what the route accepts and are NOT run against a
 * request (the handler keeps its own checks). See docs/en/api-contract.md.
 */
export type RouteDefinition = RouteCommon & (
  /** A JSON answer: `response` is its body. */
  | { responseType?: 'json'; response: z.ZodType; contentType?: never }
  /** `event-stream`: `response` is the data of one event. */
  | { responseType: 'event-stream'; response: z.ZodType; contentType?: never }
  /** A file or a string as it is. */
  | { responseType: 'binary' | 'text'; response?: never; contentType?: string }
  /** No body at all. */
  | { responseType: 'empty'; response?: never; contentType?: never }
);

/**
 * One WebSocket (one mode of a path). The schemas describe one JSON message each way; a direction that carries raw bytes or
 * terminal text has no schema.
 */
export interface WebSocketDefinition {
  summary: string;
  path: string;
  query?: z.ZodObject;
  clientMessage?: z.ZodType;
  serverMessage?: z.ZodType;
}

export function parseRouteKey(key: RouteKey): { method: HttpMethod; path: string } {
  const space = key.indexOf(' ');
  return { method: key.slice(0, space) as HttpMethod, path: key.slice(space + 1) };
}

export function successStatuses(route: RouteDefinition): readonly number[] {
  return [route.status ?? 200].flat();
}
