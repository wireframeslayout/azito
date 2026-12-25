// The access lines against the auth hook: which routes need a token, and what a task key meets with AZITO_SCOPED_AUTH off.
import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import * as fs from 'fs';
import * as path from 'path';
import { routeAccess, type RouteAccess } from '@azito/contract';
import { needsApiToken } from './apiAuthScope';
import { registerAuthHook } from './authHook';
import { formatTaskToken } from '../shared/auth/taskTokenFormat';

const lines = Object.entries(routeAccess as Record<string, RouteAccess>);
const http = lines.filter(([key]) => !key.startsWith('WS '));
const COMPAT_LIST = path.join(__dirname, 'compatOpenRoutes.txt');

/**
 * Where the declaration and the behaviour differ: with AZITO_SCOPED_AUTH off a task key passes these although its line does
 * not let it (or lets it only for what is its own).
 */
const compatOpen = http.flatMap(([key, access]) => {
  if (access.who !== 'operator' || access.always) return [];
  if (!access.task) return [key];
  return access.task.conditional ? [`${key} (another task's too)`] : [];
});

describe('access lines and the token the hook asks for', () => {
  it('asks for none exactly where the route checks its own', () => {
    const differing = http.filter(([key, access]) => {
      const url = key.slice(key.indexOf(' ') + 1);
      // A signed URL is checked by the hook itself, so the hook has to look at it.
      const tokenless = access.who === 'own-check' && access.check !== 'signed-url';
      return needsApiToken({ url, routeOptions: { url } }) === tokenless;
    });
    expect(differing.map(([key]) => key)).toEqual([]);
  });
});

describe('a task key with AZITO_SCOPED_AUTH off', () => {
  it('passes what compatOpenRoutes.txt lists, and nothing else of the operator\'s goes unnoted', () => {
    const recorded = fs.readFileSync(COMPAT_LIST, 'utf8').split('\n').filter((line) => line && !line.startsWith('#'));
    expect(compatOpen.sort()).toEqual(recorded);
  });

  it('is let through there with a would_deny in the audit log', async () => {
    const audited: { event: string; detail: { url: string; method: string } }[] = [];
    const app = Fastify({ exposeHeadRoutes: false });
    registerAuthHook(app, {
      verifyUiToken: () => false,
      taskTokenRepo: { verify: () => true },
      clients: { authenticate: () => null },
      sessionKeys: { authenticate: () => null },
      connections: {} as never,
      isMediaToken: () => false,
      isDevtoolsPath: () => false,
      auditLogService: { record: (entry: (typeof audited)[number]) => audited.push(entry) } as never,
      scopedAuthEnabled: false,
    });
    // Operator-only as registered (no `config.auth`): the routes of the list without a task access of their own.
    const open = http.filter(([, access]) => access.who === 'operator' && !access.always && !access.task).map(([key]) => key);
    for (const key of open) {
      const [method, url] = key.split(' ');
      app.route({ method: method as 'GET', url, handler: async () => ({}) });
    }
    const headers = { authorization: `Bearer ${formatTaskToken(7, 'b'.repeat(64))}` };
    for (const key of open) {
      const [method, url] = key.split(' ');
      const res = await app.inject({ method: method as 'GET', url: url.replace(/:\w+|\*/g, '1'), headers });
      expect([key, res.statusCode]).toEqual([key, 200]);
    }
    await app.close();
    expect(audited.map((entry) => `${entry.event} ${entry.detail.method} ${entry.detail.url}`)).toEqual(open.map((key) => `route_auth.would_deny ${key}`));
  });
});
