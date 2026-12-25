import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import * as fs from 'fs';
import * as path from 'path';
import { API_VERSION, contract, renderOpenApi, webSockets } from '@azito/contract';
import { buildServer } from './buildServer';
import type { Wiring } from './wiring';

/**
 * Ratchet (#772, same idea as execStringRatchet): a new HTTP route is written in the contract (packages/contract) and
 * registered with registerRoute. The routes that are not yet are listed in uncontractedRoutes.txt:
 *
 * - a route that is registered and not listed: write its contract entry; do not add the line;
 * - a listed route that is gone or now in the contract: delete the line, so the list only ever shrinks.
 *
 * The routes are read from the server as buildServer assembles it, so a plugin, a prefix or a computed path cannot hide one.
 */
const LIST = path.join(__dirname, 'uncontractedRoutes.txt');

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
const GUARDS = path.join(__dirname, 'routeGuards.txt');

/** What a route asks of a caller beyond the hook's default (the operator), and the body it takes: empty for none of these. */
function guardsOf(route: RouteOptions): string[] {
  const { auth } = route.config ?? {};
  const preHandlers = [route.preHandler ?? []].flat().length;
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
    // WebSockets (/ws...) and the built frontend's files are not the HTTP API.
    if (!/^\/(api|devtools-fe)(\/|$)/.test(route.url)) return;
    for (const method of [route.method].flat()) {
      if (method === 'OPTIONS') continue;
      const key = `${method} ${route.url}`;
      const entry = route.config?.contract;
      const guard = guardsOf(route);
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
  });
});

// A route moved onto the contract must keep its condition, preHandler and body limit: the move leaves this file as it is.
describe('route guards', () => {
  it('are what routeGuards.txt records', () => {
    const recorded = fs.readFileSync(GUARDS, 'utf8').split('\n').filter((line) => line && !line.startsWith('#'));
    expect([...guards].sort()).toEqual(recorded);
  });
});

describe('openapi.json', () => {
  it('is what the contract generates (run `npm run openapi -w packages/contract`)', () => {
    const file = path.resolve(__dirname, '../../../contract/openapi.json');
    expect(fs.readFileSync(file, 'utf8')).toBe(renderOpenApi(contract, API_VERSION, webSockets));
  });

  it('never forbids an extra field', () => {
    expect(renderOpenApi(contract, API_VERSION, webSockets)).not.toContain('"additionalProperties": false');
  });
});
