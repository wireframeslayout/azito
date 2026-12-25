import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fs from 'fs';
import * as path from 'path';
import { API_VERSION, contract, renderOpenApi } from '@azito/contract';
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

beforeAll(async () => {
  app = Fastify({ exposeHeadRoutes: false });
  app.addHook('onRoute', (route) => {
    // WebSockets (/ws...) and the built frontend's files are not the HTTP API.
    if (!/^\/(api|devtools-fe)(\/|$)/.test(route.url)) return;
    for (const method of [route.method].flat()) {
      if (method === 'OPTIONS') continue;
      const key = `${method} ${route.url}`;
      const entry = route.config?.contract;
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

describe('openapi.json', () => {
  it('is what the contract generates (run `npm run openapi -w packages/contract`)', () => {
    const file = path.resolve(__dirname, '../../../contract/openapi.json');
    expect(fs.readFileSync(file, 'utf8')).toBe(renderOpenApi(contract, API_VERSION));
  });

  it('never forbids an extra field', () => {
    expect(renderOpenApi(contract, API_VERSION)).not.toContain('"additionalProperties": false');
  });
});
