import { z } from 'zod';
import { apiErrorSchema } from './common';
import { parseRouteKey, type RouteDefinition, type RouteKey } from './route';

/** `io: 'input'` everywhere: an object never says `additionalProperties: false`, so no reader may refuse an extra field. */
function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  return rest;
}

const content = (schema: z.ZodType) => ({ content: { 'application/json': { schema: jsonSchema(schema) } } });

function parameters(schema: z.ZodObject | undefined, location: 'path' | 'query'): object[] {
  return Object.entries(schema?.shape ?? {}).map(([name, field]) => ({
    name,
    in: location,
    required: location === 'path' || !(field as z.ZodType).safeParse(undefined).success,
    schema: jsonSchema(field as z.ZodType),
  }));
}

function assertPathParams(key: RouteKey, path: string, route: RouteDefinition): void {
  const inPath = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]).sort();
  const declared = Object.keys(route.params?.shape ?? {}).sort();
  if (inPath.join() !== declared.join()) {
    throw new Error(`${key}: params [${declared.join()}] do not match the path [${inPath.join()}]`);
  }
}

function operation(key: RouteKey, path: string, route: RouteDefinition): object {
  assertPathParams(key, path, route);
  const errors = Object.entries(route.errors ?? {}).map(([status, schema]) => [status, { description: 'Error', ...content(schema) }]);
  return {
    summary: route.summary,
    parameters: [...parameters(route.params, 'path'), ...parameters(route.query, 'query')],
    ...(route.body && { requestBody: { required: true, ...content(route.body) } }),
    responses: {
      200: { description: 'OK', ...content(route.response) },
      ...Object.fromEntries(errors),
      default: { description: 'Error from a layer above the route (401, 403, 500, ...)', ...content(apiErrorSchema) },
    },
  };
}

export function buildOpenApi(routes: Record<string, RouteDefinition>, apiVersion: number): object {
  const paths: Record<string, Record<string, object>> = {};
  for (const key of Object.keys(routes).sort() as RouteKey[]) {
    const { method, path } = parseRouteKey(key);
    const openApiPath = path.replace(/:(\w+)/g, '{$1}');
    paths[openApiPath] = { ...paths[openApiPath], [method.toLowerCase()]: operation(key, path, routes[key]) };
  }
  return { openapi: '3.1.0', info: { title: 'AZITO hub API', version: String(apiVersion) }, paths };
}

/** The committed text of `openapi.json`. */
export function renderOpenApi(routes: Record<string, RouteDefinition>, apiVersion: number): string {
  return `${JSON.stringify(buildOpenApi(routes, apiVersion), null, 2)}\n`;
}
