import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import multipart from '@fastify/multipart';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { AuditLogService } from '../shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../shared/audit/AuditLogRepository';
import { requireOperator } from '../shared/auth/requireOperator';
import { createTokenVerifier } from '../modules/servers/auth/tokenAuth';
import { SqliteClientRepository } from '../modules/clients/SqliteClientRepository';
import { ClientConnections } from '../modules/clients/ClientConnections';
import { ClientService } from '../modules/clients/ClientService';
import clientRoutes from '../modules/clients/routes';
import { registerAuthHook } from './authHook';
import { admitWebSocket } from './wsAuth';
import { WsTicketStore } from '../shared/auth/WsTicketStore';

const UI_TOKEN = 'a'.repeat(64);
const TASK_TOKEN = `azt.task.7.${'b'.repeat(64)}`;
const ALL_MODES = ['events', 'task-logs', 'browser', 'devtools', 'terminal', null];

interface Opened {
  socket: WebSocket;
  closed: Promise<number>;
  /** The first message, or the close code when the server refused. */
  first: Promise<string | number>;
}

describe.each([false, true])('registered clients (AZITO_SCOPED_AUTH=%s)', (scopedAuthEnabled) => {
  let dir: string;
  let db: SqliteDatabase;
  let app: FastifyInstance;
  let port: number;
  let received: string[];
  let executed: string[];
  let repo: SqliteClientRepository;
  let connectionsOf: ClientConnections;
  let onInput: () => void;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'azito-clients-'));
    db = openDatabase(path.join(dir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
    const auditLogService = new AuditLogService(new SqliteAuditLogRepository(db));
    const connections = new ClientConnections();
    connectionsOf = connections;
    repo = new SqliteClientRepository(db);
    const clientService = new ClientService(repo, connections, auditLogService, { deleteByClient: () => undefined });
    executed = [];
    onInput = () => undefined;
    const verifyUiToken = createTokenVerifier(UI_TOKEN);
    received = [];

    app = Fastify();
    await app.register(websocket);
    await app.register(multipart);
    registerAuthHook(app, {
      verifyUiToken,
      taskTokenRepo: { verify: () => true },
      clients: clientService,
      sessionKeys: { authenticate: () => null },
      connections,
      isMediaToken: () => false,
      isDevtoolsPath: () => false,
      auditLogService,
      scopedAuthEnabled,
    });
    await app.register(clientRoutes, { clientService });
    app.get('/api/projects', async () => []);
    app.post('/api/projects', async () => ({ ok: true }));
    app.get('/api/providers', async () => []);
    app.put('/api/guarded', { preHandler: requireOperator('test.guarded') }, async () => ({ ok: true }));
    app.post('/api/panes/keys', async () => { executed.push('keys'); return { ok: true }; });
    app.post('/api/upload', async (request) => {
      executed.push('upload started');
      await (await request.file())!.toBuffer();
      executed.push('upload saved');
      return { ok: true };
    });
    await app.register(async (fastify) => {
      fastify.get('/ws', { websocket: true }, (socket, request) => {
        const url = new URL(request.url, 'http://localhost');
        if (!admitWebSocket(socket, url, { verifyUiToken, clients: clientService, connections, tickets: new WsTicketStore(connections) })) return;
        socket.on('message', (data) => { received.push(String(data)); onInput(); });
        socket.send('admitted');
      });
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate();
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, token: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

  async function register(scope: 'operator' | 'read'): Promise<{ id: number; token: string }> {
    const res = await call('POST', '/api/clients', UI_TOKEN, { name: 'phone', kind: 'mobile', scope });
    expect(res.statusCode).toBe(200);
    return { id: res.json().client.id, token: res.json().token };
  }

  function open(token: string, mode: string | null): Opened {
    const query = new URLSearchParams({ token, ...(mode ? { mode } : {}) });
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?${query}`);
    sockets.push(socket);
    const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)));
    const first = new Promise<string | number>((resolve) => {
      socket.once('message', (data) => resolve(String(data)));
      void closed.then(resolve);
    });
    return { socket, closed, first };
  }

  /** Sends the headers and the first part of a POST, and holds the rest back until `finish`. */
  function beginPost(url: string, token: string, contentType: string, head: string, tail: string, agent?: http.Agent) {
    const request = http.request({
      host: '127.0.0.1', port, path: url, method: 'POST', agent,
      headers: { authorization: `Bearer ${token}`, 'content-type': contentType, 'content-length': Buffer.byteLength(head + tail) },
    });
    const outcome = new Promise<number | 'cut'>((resolve) => {
      request.on('response', (res) => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
      request.on('error', () => resolve('cut'));
    });
    request.write(head);
    return { outcome, finish: () => request.end(tail) };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  const holdKeys = (token: string, agent?: http.Agent) => beginPost('/api/panes/keys', token, 'application/json', '{"keys":', '"x"}', agent);

  it.each(['revoke', 'token'])('does not run a request whose body was still arriving at %s', async (action) => {
    const { id, token } = await register('operator');
    const post = holdKeys(token);
    await settle();
    await call('POST', `/api/clients/${id}/${action}`, UI_TOKEN);
    expect(await post.outcome).toBe('cut');
    expect(executed).toEqual([]);
  });

  it.each(['revoke', 'token'])('stops an upload in progress at %s', async (action) => {
    const { id, token } = await register('operator');
    const head = '--b\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nfirst half ';
    const post = beginPost('/api/upload', token, 'multipart/form-data; boundary=b', head, 'second half\r\n--b--\r\n');
    await vi.waitFor(() => expect(executed).toEqual(['upload started']), { timeout: 10_000 });
    await call('POST', `/api/clients/${id}/${action}`, UI_TOKEN);
    expect(await post.outcome).toBe('cut');
    await settle();
    expect(executed).toEqual(['upload started']);
  });

  it('checks the token again after the body, when the connection was not cut', async () => {
    const { id, token } = await register('operator');
    const post = holdKeys(token);
    await settle();
    repo.revoke(id, 'test');
    post.finish();
    expect(await post.outcome).toBe(401);
    expect(executed).toEqual([]);
  });

  it('forgets a finished request, leaving its keep-alive connection to the next caller', async () => {
    const { id, token } = await register('operator');
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const first = holdKeys(token, agent);
    first.finish();
    expect(await first.outcome).toBe(200);
    const next = holdKeys(UI_TOKEN, agent);
    await settle();
    await call('POST', `/api/clients/${id}/revoke`, UI_TOKEN);
    next.finish();
    expect(await next.outcome).toBe(200);
    agent.destroy();
  });

  it('delivers none of the frames already received when it is revoked', async () => {
    const { id, token } = await register('operator');
    const opened = open(token, 'terminal');
    expect(await opened.first).toBe('admitted');
    // Revoked while the first frame is being handled: the rest of the same TCP segment is still in `ws`'s buffer.
    onInput = () => { repo.revoke(id, 'test'); connectionsOf.closeAll(id); };
    for (let i = 0; i < 2_000; i++) opened.socket.send('x'.repeat(64));
    await opened.closed;
    await settle();
    expect(received).toHaveLength(1);
  });

  it('leaves the UI token and task tokens as they were', async () => {
    expect((await call('GET', '/api/projects', UI_TOKEN)).statusCode).toBe(200);
    expect((await call('PUT', '/api/guarded', UI_TOKEN)).statusCode).toBe(200);
    for (const mode of ALL_MODES) expect(await open(UI_TOKEN, mode).first).toBe('admitted');
    expect((await call('GET', '/api/providers', TASK_TOKEN)).statusCode).toBe(scopedAuthEnabled ? 403 : 200);
    expect((await call('PUT', '/api/guarded', TASK_TOKEN)).statusCode).toBe(403);
    expect(await open(TASK_TOKEN, 'events').first).toBe(1008);
  });

  it('returns the token once and stores only its hash', async () => {
    const { id, token } = await register('operator');
    expect(token).toMatch(new RegExp(`^azt\\.client\\.${id}\\.[0-9a-f]{64}$`));
    const secret = token.split('.')[3];
    const stored = JSON.stringify([db.prepare('SELECT * FROM client_tokens').all(), db.prepare('SELECT * FROM audit_log').all()]);
    expect(stored).not.toContain(secret);
    expect((await call('GET', '/api/clients', UI_TOKEN)).body).not.toContain(secret);
  });

  it('lets an operator-scope client use operator routes and every WebSocket mode', async () => {
    const { token } = await register('operator');
    expect((await call('POST', '/api/projects', token)).statusCode).toBe(200);
    expect((await call('PUT', '/api/guarded', token)).statusCode).toBe(200);
    for (const mode of ALL_MODES) expect(await open(token, mode).first).toBe('admitted');
  });

  it.each(['operator', 'read'] as const)('never lets a %s client manage clients', async (scope) => {
    const { id, token } = await register(scope);
    for (const res of [
      await call('GET', '/api/clients', token),
      await call('POST', '/api/clients', token, { name: 'x', kind: 'cli', scope: 'operator' }),
      await call('PATCH', `/api/clients/${id}`, token, { name: 'x' }),
      await call('POST', `/api/clients/${id}/revoke`, token),
      await call('POST', `/api/clients/${id}/token`, token),
    ]) {
      expect(res.statusCode).toBe(403);
    }
  });

  it('refuses a task token on client management even in compat mode', async () => {
    const res = await call('POST', '/api/clients', TASK_TOKEN, { name: 'x', kind: 'cli', scope: 'operator' });
    expect(res.statusCode).toBe(403);
  });

  it('holds a read client to the read routes and the notification stream in both auth modes', async () => {
    const { token } = await register('read');
    expect((await call('GET', '/api/projects', token)).statusCode).toBe(200);
    expect((await app.inject({ method: 'HEAD', url: '/api/projects', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    for (const [method, url] of [['POST', '/api/projects'], ['GET', '/api/providers'], ['PUT', '/api/guarded'], ['GET', '/api/nothing']] as const) {
      expect((await call(method, url, token)).statusCode).toBe(403);
    }
    expect(await open(token, 'events').first).toBe('admitted');
    for (const mode of ALL_MODES.filter((m) => m !== 'events')) expect(await open(token, mode).first).toBe(1008);
  });

  it('stops a revoked client at once, cutting its open sockets and nothing else', async () => {
    const { id, token } = await register('operator');
    const other = await register('operator');
    const mine = ALL_MODES.map((mode) => open(token, mode));
    const theirs = open(other.token, 'events');
    const ui = open(UI_TOKEN, 'events');
    for (const opened of [...mine, theirs, ui]) expect(await opened.first).toBe('admitted');

    expect((await call('POST', `/api/clients/${id}/revoke`, UI_TOKEN)).statusCode).toBe(200);

    await Promise.all(mine.map((opened) => opened.closed));
    expect((await call('GET', '/api/projects', token)).statusCode).toBe(401);
    expect(await open(token, 'events').first).toBe(1008);
    expect(theirs.socket.readyState).toBe(WebSocket.OPEN);
    expect(ui.socket.readyState).toBe(WebSocket.OPEN);
    expect((await call('POST', `/api/clients/${id}/token`, UI_TOKEN)).statusCode).toBe(409);
  });

  it('cuts sockets and drops the old token when a token is reissued', async () => {
    const { id, token } = await register('operator');
    const opened = open(token, 'events');
    expect(await opened.first).toBe('admitted');
    const reissued = (await call('POST', `/api/clients/${id}/token`, UI_TOKEN)).json().token as string;
    await opened.closed;
    expect((await call('GET', '/api/projects', token)).statusCode).toBe(401);
    expect((await call('GET', '/api/projects', reissued)).statusCode).toBe(200);
  });

  it('writes the last use at most once a minute', async () => {
    const { id, token } = await register('read');
    const lastUsed = () => (db.prepare('SELECT last_used_at AS at FROM clients WHERE id = ?').get(id) as { at: string | null }).at;
    const set = (modifier: string) => db.prepare("UPDATE clients SET last_used_at = datetime('now', ?) WHERE id = ?").run(modifier, id);
    expect(lastUsed()).toBeNull();
    await call('GET', '/api/projects', token);
    expect(lastUsed()).not.toBeNull();
    set('-30 seconds');
    const recent = lastUsed();
    await call('GET', '/api/projects', token);
    expect(lastUsed()).toBe(recent);
    set('-2 minutes');
    const old = lastUsed();
    await call('GET', '/api/projects', token);
    expect(lastUsed()).not.toBe(old);
  });

  it('renames, rejects bad input and audits without a row for unknown ids', async () => {
    const { id, token } = await register('read');
    expect((await call('PATCH', `/api/clients/${id}`, UI_TOKEN, { name: 'tablet' })).json().name).toBe('tablet');
    expect((await call('POST', '/api/clients', UI_TOKEN, { name: ' ', kind: 'cli', scope: 'read' })).statusCode).toBe(400);
    expect((await call('POST', '/api/clients', UI_TOKEN, { name: 'x', kind: 'cli', scope: 'admin' })).statusCode).toBe(400);
    expect((await call('POST', '/api/clients/999/revoke', UI_TOKEN)).statusCode).toBe(404);
    await call('GET', '/api/projects', `azt.client.${id}.${'0'.repeat(64)}`);
    await call('GET', '/api/projects', `azt.client.999.${'0'.repeat(64)}`);
    await call('GET', '/api/providers', token);
    const rows = db.prepare('SELECT actor_class, actor_id, event FROM audit_log ORDER BY id').all() as { actor_class: string; actor_id: number | null; event: string }[];
    expect(rows.map((r) => r.event)).toEqual(['client.registered', 'client.renamed', 'client_token.rejected', 'route_auth.denied']);
    expect(rows[3]).toMatchObject({ actor_class: 'client', actor_id: id });
  });

  it('delivers no input after revocation even if the peer ignores the close', async () => {
    const { id, token } = await register('operator');
    const opened = open(token, 'terminal');
    expect(await opened.first).toBe('admitted');
    opened.socket.pause();
    await call('POST', `/api/clients/${id}/revoke`, UI_TOKEN);
    opened.socket.send('typed after revocation', () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toEqual([]);
    opened.socket.resume();
    await opened.closed;
  });
});
