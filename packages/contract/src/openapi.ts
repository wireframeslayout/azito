import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from './common';
import { parseRouteKey, successStatuses, type RouteDefinition, type RouteKey, type WebSocketDefinition } from './route';

/** `io: 'input'` everywhere: an object never says `additionalProperties: false`, so no reader may refuse an extra field. */
function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  return rest;
}

const content = (schema: z.ZodType, mediaType = 'application/json') => ({ content: { [mediaType]: { schema: jsonSchema(schema) } } });

const BODY_MEDIA_TYPES = { multipart: 'multipart/form-data', raw: 'application/octet-stream' };

/** OpenAPI has no wildcard: the rest of the path is a parameter of its own name. */
const openApiName = (name: string) => (name === '*' ? 'wildcard' : name);

function parameters(schema: z.ZodObject | undefined, location: 'path' | 'query'): object[] {
  return Object.entries(schema?.shape ?? {}).map(([name, field]) => ({
    name: openApiName(name),
    in: location,
    required: location === 'path' || !(field as z.ZodType).safeParse(undefined).success,
    schema: jsonSchema(field as z.ZodType),
  }));
}

function assertPathParams(key: RouteKey, path: string, route: RouteDefinition): void {
  const inPath = [...path.matchAll(/:(\w+)|(\*)/g)].map((m) => m[1] ?? m[2]).sort();
  const declared = Object.keys(route.params?.shape ?? {}).sort();
  if (inPath.join() !== declared.join()) {
    throw new Error(`${key}: params [${declared.join()}] do not match the path [${inPath.join()}]`);
  }
}

function successContent(route: RouteDefinition): object {
  if (route.responseType === 'empty') return {};
  if (route.responseType === 'binary' || route.responseType === 'text') {
    const fallback = route.responseType === 'binary' ? 'application/octet-stream' : 'text/plain';
    const schema = { type: 'string', ...(route.responseType === 'binary' && { format: 'binary' }) };
    return { content: { [route.contentType ?? fallback]: { schema } } };
  }
  // Only the file, string and empty answers have no schema, and they have returned above.
  return content(route.response as z.ZodType, route.responseType === 'event-stream' ? 'text/event-stream' : undefined);
}

function errorResponses(route: RouteDefinition): [string, object][] {
  const errors: Record<string, z.ZodType | null> = { ...route.errors };
  if (route.validateInput) errors[400] = errors[400] ? z.union([errors[400], invalidRequestSchema]) : invalidRequestSchema;
  if (route.otherErrors) errors.default = route.otherErrors;
  return Object.entries(errors).map(([status, schema]) => [status, { description: 'Error', ...(schema && content(schema)) }]);
}

function operation(key: RouteKey, path: string, route: RouteDefinition): object {
  assertPathParams(key, path, route);
  const success = successStatuses(route).map((status) => [String(status), { description: 'Success', ...successContent(route) }]);
  return {
    summary: route.summary,
    parameters: [...parameters(route.params, 'path'), ...parameters(route.query, 'query')],
    ...(route.body && { requestBody: { required: !route.body.safeParse(undefined).success, ...content(route.body, route.bodyType && BODY_MEDIA_TYPES[route.bodyType]) } }),
    responses: {
      ...Object.fromEntries([...success, ...errorResponses(route)]),
      default: { description: 'Error from a layer above the route (401, 403, 500, ...)', ...content(apiErrorSchema) },
    },
  };
}

/** OpenAPI does not describe WebSockets: they go into the `x-websockets` extension. */
function webSocket(definition: WebSocketDefinition): object {
  return {
    summary: definition.summary,
    path: definition.path,
    parameters: parameters(definition.query, 'query'),
    ...(definition.clientMessage && { clientMessage: jsonSchema(definition.clientMessage) }),
    ...(definition.serverMessage && { serverMessage: jsonSchema(definition.serverMessage) }),
  };
}

export function buildOpenApi(
  routes: Record<string, RouteDefinition>,
  apiVersion: number,
  webSockets: Record<string, WebSocketDefinition> = {},
): object {
  const paths: Record<string, Record<string, object>> = {};
  for (const key of Object.keys(routes).sort() as RouteKey[]) {
    const { method, path } = parseRouteKey(key);
    const openApiPath = path.replace(/:(\w+)/g, '{$1}').replace('*', `{${openApiName('*')}}`);
    paths[openApiPath] = { ...paths[openApiPath], [method.toLowerCase()]: operation(key, path, routes[key]) };
  }
  const sockets = Object.keys(webSockets).sort().map((name) => [name, webSocket(webSockets[name])]);
  return {
    openapi: '3.1.0',
    info: { title: 'AZITO hub API', version: String(apiVersion) },
    paths,
    ...(sockets.length && { 'x-websockets': Object.fromEntries(sockets) }),
  };
}

/** The committed text of `openapi.json`. */
export function renderOpenApi(...args: Parameters<typeof buildOpenApi>): string {
  return `${JSON.stringify(buildOpenApi(...args), null, 2)}\n`;
}
