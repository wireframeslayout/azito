import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { API_VERSION, contract, renderOpenApi, webSockets, routeAccess, type RouteAccess, type RouteDefinition } from '@azito/contract';
import { buildServer } from './buildServer';
import { listClientReadRoutes } from '../shared/auth/clientReadRoutes';
import type { Wiring } from './wiring';

/**
 * Ratchet (#772, same idea as execStringRatchet): a new HTTP route is written in the contract (packages/contract) and
 * registered with registerRoute. The routes that are not yet are listed in uncontractedRoutes.txt:
 *
 * - a route that is registered and not listed: write its contract entry; do not add the line;
 * - a listed route that is gone or now in the contract: delete the line, so the list only ever shrinks.
 *
 * The routes are read from the server as buildServer assembles it, so a plugin, a prefix or a computed path cannot hide one:
 * every path counts, WebSockets included (`WS <path>`). Adding a line also takes raising UNCONTRACTED_COUNT.
 */
const LIST = path.join(__dirname, 'uncontractedRoutes.txt');
/** The number of lines of the list. Lower it with each line removed; it is never raised. */
const UNCONTRACTED_COUNT = 64;

// The built frontend's files are served only where `public/` exists: without it, the routes are the same on every machine.
vi.mock('../shared/releaseInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/releaseInfo')>()),
  resolveRoot: () => '/nonexistent-azito-root',
}));

/**
 * A Wiring whose every member can be read, called and constructed with, and does nothing: enough for buildServer to
 * register its routes (no request is ever sent). The few values it reads for real are given.
 */
function stubWiring(): Wiring {
  const stub = (): unknown => new Proxy(function () {}, {
    // Not a thenable, so awaiting a stubbed call ends.
    get: (_target, key) => (key === 'then' ? undefined : key === Symbol.iterator ? [][Symbol.iterator].bind([]) : stub()),
    apply: () => stub(),
  });
  const values: Record<string, unknown> = {
    uiToken: 'a'.repeat(64),
    webhookToken: 'b'.repeat(64),
    mediaSigningKey: Buffer.alloc(32),
    harnessPrefix: '',
    scopedAuthEnabled: false,
  };
  return new Proxy(values, {
    get: (target, key) => (typeof key === 'string' && key in target ? target[key] : stub()),
  }) as unknown as Wiring;
}

let app: FastifyInstance;
const contracted: string[] = [];
const uncontracted: string[] = [];
const guards: string[] = [];
/** What each route's registration asks of a caller, to hold its access line against. */
const asked = new Map<string, { classes?: string[]; operation?: string; condition: boolean; guards: string[] }>();
const GUARDS = path.join(__dirname, 'routeGuards.txt');

/** What a route asks of a caller beyond the hook's default (the operator), and the body it takes: empty for none of these. */
function guardsOf(route: RouteOptions): string[] {
  const { auth } = route.config ?? {};
  // The input check registerRoute adds itself is not the route's guard.
  const added = (contract as Record<string, RouteDefinition>)[route.config?.contract ?? '']?.validateInput ? 1 : 0;
  const preHandlers = [route.preHandler ?? []].flat().length - added;
  return [
    ...(auth ? [`classes=${auth.classes.join('|')}`, `operation=${auth.operation}`] : []),
    ...(auth?.condition ? ['condition'] : []),
    ...(preHandlers ? [`preHandler=${preHandlers}`] : []),
    ...(route.bodyLimit ? [`bodyLimit=${route.bodyLimit}`] : []),
  ];
}

beforeAll(async () => {
  app = Fastify({ exposeHeadRoutes: false });
  app.addHook('onRoute', (route) => {
    const methods = (route as { websocket?: boolean }).websocket ? ['WS'] : [route.method].flat();
    for (const method of methods) {
      if (method === 'OPTIONS') continue;
      const key = `${method} ${route.url}`;
      const entry = route.config?.contract;
      const guard = guardsOf(route);
      const { auth } = route.config ?? {};
      asked.set(key, {
        classes: auth?.classes, operation: auth?.operation, condition: Boolean(auth?.condition),
        guards: [route.preHandler ?? []].flat().flatMap((handler) => (handler as { guard?: string }).guard ?? []),
      });
      if (guard.length) guards.push([key, ...guard].join(' '));
      if (entry === key) contracted.push(key);
      else uncontracted.push(key);
    }
  });
  await buildServer(app, stubWiring(), 0);
  await app.ready();
});
afterAll(() => app.close());

describe('API contract ratchet', () => {
  it('registers every contract entry exactly once', () => {
    expect(contracted.sort()).toEqual(Object.keys(contract).sort());
  });

  it('has no route outside the contract beyond the listed ones', () => {
    const listed = fs.readFileSync(LIST, 'utf8').split('\n').filter((line) => line && !line.startsWith('#'));
    const actual = [...uncontracted].sort();
    expect({
      notListed: actual.filter((key) => !listed.includes(key)),
      stale: listed.filter((key) => !actual.includes(key)),
    }).toEqual({ notListed: [], stale: [] });
    expect(listed).toEqual(actual);
    expect(listed.length).toBe(UNCONTRACTED_COUNT);
  });

  it('has a GET for every route a read client may call', () => {
    const registered = new Set([...contracted, ...uncontracted]);
    expect(listClientReadRoutes().filter((url) => !registered.has(`GET ${url}`))).toEqual([]);
  });
});

// A route moved onto the contract must keep its condition, preHandler and body limit: the move leaves this file as it is.
describe('route guards', () => {
  it('are what routeGuards.txt records', () => {
    const recorded = fs.readFileSync(GUARDS, 'utf8').split('\n').filter((line) => line && !line.startsWith('#'));
    expect([...guards].sort()).toEqual(recorded);
  });
});

// Who may call a route is its line in packages/contract/src/access.ts; a route without one fails here.
describe('route access', () => {
  const lines = routeAccess as Record<string, RouteAccess>;

  it('declares every route of the server, and no other', () => {
    const registered = [...asked.keys()];
    expect({
      undeclared: registered.filter((key) => !(key in lines)),
      stale: Object.keys(lines).filter((key) => !asked.has(key)),
    }).toEqual({ undeclared: [], stale: [] });
  });

  /** What the registration must look like for a line. */
  function askedBy(access: RouteAccess) {
    const task = access.who === 'operator' ? access.task : undefined;
    let guards: string[] = [];
    if (access.who === 'ui-token') guards = ['ui-token'];
    else if (access.who === 'operator' && access.always) guards = ['operator'];
    return { classes: task && ['task'], operation: task?.operation, condition: Boolean(task?.conditional), guards };
  }

  it('is what the server asks of each route', () => {
    const differing = [...asked].filter(([key, actual]) => key in lines && !isDeepStrictEqual(actual, askedBy(lines[key])));
    expect(differing.map(([key, actual]) => ({ key, actual, declared: askedBy(lines[key]) }))).toEqual([]);
  });
});

describe('WebSocket modes', () => {
  // `/ws` stays on the list above (one route); its modes are what the contract writes. No `mode` is a terminal.
  it('has a contract entry for every mode the hub serves', () => {
    const source = fs.readFileSync(path.join(__dirname, 'buildServer.ts'), 'utf8');
    const modes = [...source.matchAll(/mode === '([a-z-]+)'/g)].map((match) => match[1]);
    expect(modes.length).toBeGreaterThan(0);
    expect(modes.filter((mode) => !(mode in webSockets))).toEqual([]);
    expect(webSockets).toHaveProperty('terminal');
  });
});

describe('openapi.json', () => {
  it('is what the contract generates (run `npm run openapi -w packages/contract`)', () => {
    const file = path.resolve(__dirname, '../../../contract/openapi.json');
    expect(fs.readFileSync(file, 'utf8')).toBe(renderOpenApi(contract, API_VERSION, webSockets));
  });

  // Only the body of a route that validates its input may say so: a response, or an input the server does not check, never.
  it('forbids an extra field nowhere but in the body of a route with validateInput', () => {
    const forbidding: string[] = [];
    const definitions = contract as Record<string, RouteDefinition>;
    for (const [key, definition] of Object.entries(definitions)) {
      const rendered = JSON.parse(renderOpenApi({ [key]: definition }, API_VERSION)) as { paths: Record<string, Record<string, { requestBody?: unknown }>> };
      const operation = Object.values(Object.values(rendered.paths)[0])[0];
      if (definition.validateInput) delete operation.requestBody;
      if (JSON.stringify(operation).includes('"additionalProperties":false')) forbidding.push(key);
    }
    expect(forbidding).toEqual([]);
  });
});
