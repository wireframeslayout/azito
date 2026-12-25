import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { resolveLocalHubApi, runClientCommand, type HubApi } from './clientCommand';

describe('azito client', () => {
  let app: FastifyInstance;
  let hub: HubApi;
  let requests: { method: string; url: string; auth: string | undefined; body: unknown }[];
  let lines: string[];

  beforeEach(async () => {
    requests = [];
    lines = [];
    app = Fastify();
    app.get('/api/health', async () => ({ status: 'ok', scopedAuthEnabled: false }));
    app.addHook('preHandler', async (request) => {
      if (request.url === '/api/health') return;
      requests.push({ method: request.method, url: request.url, auth: request.headers.authorization, body: request.body });
    });
    app.post('/api/clients', async (request, reply) => {
      if ((request.body as { scope: string }).scope === 'admin') {
        return reply.status(400).send({ error: 'Invalid request', code: 'invalid_request', issues: [{ path: 'body.scope', code: 'invalid_value' }] });
      }
      return { client: { id: 3, name: 'phone', scope: 'read' }, token: 'azt.client.3.secret' };
    });
    app.get('/api/clients', async () => [{ id: 3, name: 'phone', kind: 'mobile', scope: 'read', createdAt: 'c', lastUsedAt: null, revokedAt: 'r' }]);
    app.post('/api/clients/:id/revoke', async (_request, reply) => reply.status(404).send({ error: 'Client not found' }));
    await app.listen({ port: 0, host: '127.0.0.1' });
    hub = { url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, uiToken: 'ui' };
  });

  afterEach(async () => {
    await app.close();
  });

  const run = (...args: string[]) => runClientCommand(args, () => hub, (line) => lines.push(line));

  it('registers through the hub with the UI token and prints the token', async () => {
    await run('add', 'phone', '--scope', 'read', '--kind', 'mobile');
    expect(requests[0]).toEqual({ method: 'POST', url: '/api/clients', auth: 'Bearer ui', body: { name: 'phone', scope: 'read', kind: 'mobile' } });
    expect(lines.at(-1)).toBe('azt.client.3.secret');
  });

  it('lists clients', async () => {
    await run('list');
    expect(lines).toEqual(['3\tphone\tmobile\tread\tcreated c\tlast used never\trevoked r']);
  });

  it('reports the hub answer when revocation fails', async () => {
    await expect(run('revoke', '9')).rejects.toThrow('The hub answered 404');
  });

  it('says which field the hub refused', async () => {
    await expect(run('add', 'phone', '--scope', 'admin', '--kind', 'mobile'))
      .rejects.toThrow('The hub refused the request: body.scope (invalid_value)\nUsage:');
  });

  it('refuses incomplete arguments without calling the hub', async () => {
    for (const args of [['add', 'phone'], ['add', '--scope', 'read'], ['revoke', 'abc'], []]) {
      await expect(run(...args)).rejects.toThrow('Usage');
    }
    expect(requests).toEqual([]);
  });

  it('says so when the hub is not running', async () => {
    hub = { url: 'http://127.0.0.1:1', uiToken: 'ui' };
    await expect(run('list')).rejects.toThrow('Could not reach the hub');
  });

  it('sends no token to a service that is not the hub', async () => {
    const other = Fastify();
    const seen: (string | undefined)[] = [];
    other.addHook('onRequest', async (request) => { seen.push(request.headers.authorization); });
    other.get('/api/health', async () => ({ status: 'ok' }));
    await other.listen({ port: 0, host: '127.0.0.1' });
    hub = { url: `http://127.0.0.1:${(other.server.address() as AddressInfo).port}`, uiToken: 'ui' };
    await expect(run('list')).rejects.toThrow('not an AZITO hub');
    await other.close();
    expect(seen).toEqual([undefined]);
  });
});

describe('hub settings of this machine', () => {
  it.each([
    [true, 'http://127.0.0.1:4100', 'file-token'],
    [false, 'http://127.0.0.1:3000', 'env-token'],
  ])('are read in the hub\'s own order (release=%s)', (releaseMode, url, uiToken) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'azito-client-cli-'));
    const envFile = path.join(dir, '.env');
    writeFileSync(envFile, 'PORT=4100\nAZITO_UI_TOKEN=file-token\n');
    const guard = createSecretFileGuard(process.platform, process.env);
    const env = { PORT: '3000', AZITO_UI_TOKEN: 'env-token' };
    expect(resolveLocalHubApi(guard, { env, envFile, releaseMode })).toEqual({ url, uiToken });
    rmSync(dir, { recursive: true, force: true });
  });
});
