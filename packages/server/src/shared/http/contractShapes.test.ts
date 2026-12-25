// The shapes no route of the contract uses yet (201 / 204, text, raw body, server-sent events, WebSockets): what OpenAPI
// and the check say about them.
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { buildOpenApi, type RouteDefinition, type WebSocketDefinition } from '@azito/contract';
import { webSocketMessageIssues } from './contractIssues';

const routes: Record<string, RouteDefinition> = {
  'POST /api/things': { summary: 's', status: 201, response: z.object({ id: z.number() }) },
  'DELETE /api/things/:id': { summary: 's', params: z.object({ id: z.string() }), status: 204, responseType: 'empty' },
  'PUT /api/things/*': { summary: 's', params: z.object({ '*': z.string() }), bodyType: 'raw', body: z.string(), responseType: 'text' },
  'POST /api/stream': { summary: 's', responseType: 'event-stream', response: z.object({ delta: z.string() }) },
};
const socket: WebSocketDefinition = {
  summary: 's', path: '/ws', query: z.object({ mode: z.literal('events') }),
  serverMessage: z.object({ type: z.string() }),
};

describe('OpenAPI of the other shapes', () => {
  const document = buildOpenApi(routes, 1, { events: socket }) as {
    paths: Record<string, Record<string, { requestBody?: { content: object }; responses: Record<string, { content?: object }> }>>;
    'x-websockets': Record<string, { path: string; serverMessage: object }>;
  };
  const operation = (path: string, method: string) => document.paths[path][method];

  it('writes the declared success status and no body for empty', () => {
    expect(Object.keys(operation('/api/things', 'post').responses)).toEqual(['201', 'default']);
    expect(operation('/api/things/{id}', 'delete').responses['204']).toEqual({ description: 'Success' });
  });

  it('writes the media types of a raw body, a text answer and an event stream', () => {
    const put = operation('/api/things/{wildcard}', 'put');
    expect(Object.keys(put.requestBody?.content ?? {})).toEqual(['application/octet-stream']);
    expect(Object.keys(put.responses['200'].content ?? {})).toEqual(['text/plain']);
    expect(Object.keys(operation('/api/stream', 'post').responses['200'].content ?? {})).toEqual(['text/event-stream']);
  });

  it('writes WebSockets into x-websockets', () => {
    expect(document['x-websockets'].events).toMatchObject({ path: '/ws', serverMessage: { type: 'object' } });
  });
});

describe('webSocketMessageIssues', () => {
  it('holds one frame against the direction it went', () => {
    expect(webSocketMessageIssues(socket, 'serverMessage', '{"type":"a"}')).toEqual([]);
    expect(webSocketMessageIssues(socket, 'serverMessage', '{"type":"a","x":1}')).toEqual(['x: undocumented']);
    expect(webSocketMessageIssues(socket, 'serverMessage', 'raw text')).toEqual(['not_json']);
    expect(webSocketMessageIssues(socket, 'clientMessage', '{}')).toEqual(['undeclared_direction']);
  });
});
