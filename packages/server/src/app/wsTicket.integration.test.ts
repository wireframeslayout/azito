import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { AuditLogService } from '../shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../shared/audit/AuditLogRepository';
import { WS_TICKET_TTL_MS, WsTicketStore } from '../shared/auth/WsTicketStore';
import { serializeRequestForLog } from '../shared/redactUrlSecrets';
import { createTokenVerifier } from '../modules/servers/auth/tokenAuth';
import { SqliteClientRepository } from '../modules/clients/SqliteClientRepository';
import { ClientConnections } from '../modules/clients/ClientConnections';
import { ClientService } from '../modules/clients/ClientService';
import clientRoutes from '../modules/clients/routes';
import { registerAuthHook } from './authHook';
import { admitWebSocket } from './wsAuth';
import wsTicketRoute from './wsTicketRoute';

const UI_TOKEN = 'a'.repeat(64);
const TASK_TOKEN = `azt.task.7.${'b'.repeat(64)}`;

describe.each([false, true])('WebSocket tickets (AZITO_SCOPED_AUTH=%s)', (scopedAuthEnabled) => {
  let dir: string;
  let db: SqliteDatabase;
  let app: FastifyInstance;
  let port: number;
  let now: number;
  let log: string;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'azito-ws-ticket-'));
    db = openDatabase(path.join(dir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
    now = Date.now();
    log = '';
    const auditLogService = new AuditLogService(new SqliteAuditLogRepository(db));
    const connections = new ClientConnections();
    const clients = new ClientService(new SqliteClientRepository(db), connections, auditLogService, { deleteByClient: () => undefined });
    const tickets = new WsTicketStore(connections, () => now);
    const verifyUiToken = createTokenVerifier(UI_TOKEN);
    app = Fastify({ logger: { serializers: { req: serializeRequestForLog }, stream: { write: (line: string) => { log += line; } } } });
    await app.register(websocket);
    registerAuthHook(app, {
      verifyUiToken, taskTokenRepo: { verify: () => true }, clients, connections, sessionKeys: { authenticate: () => null },
      isMediaToken: () => false,
      isDevtoolsPath: () => false, auditLogService, scopedAuthEnabled,
    });
    await app.register(clientRoutes, { clientService: clients });
    await app.register(wsTicketRoute, { tickets });
    app.get('/devtools-fe/*', async () => ({}));
    await app.register(async (fastify) => {
      fastify.get('/ws', { websocket: true }, (socket, request) => {
        const url = new URL(request.url, 'http://localhost');
        if (!admitWebSocket(socket, url, { verifyUiToken, clients, connections, tickets })) return;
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

  const ask = (token: string, mode: string | null) =>
    app.inject({ method: 'POST', url: '/api/ws-ticket', headers: { authorization: `Bearer ${token}` }, payload: { mode } });
  const ticketFor = async (token: string, mode: string | null) => (await ask(token, mode)).json().ticket as string;

  async function register(scope: 'operator' | 'read'): Promise<{ id: number; token: string }> {
    const res = await app.inject({
      method: 'POST', url: '/api/clients', headers: { authorization: `Bearer ${UI_TOKEN}` }, payload: { name: 'phone', kind: 'mobile', scope },
    });
    return { id: res.json().client.id, token: res.json().token };
  }

  /** The first message, or the close code when the server refused. */
  function open(params: Record<string, string>): { socket: WebSocket; first: Promise<string | number>; closed: Promise<number> } {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?${new URLSearchParams(params)}`);
    sockets.push(socket);
    const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)));
    const first = new Promise<string | number>((resolve) => {
      socket.once('message', (data) => resolve(String(data)));
      void closed.then(resolve);
    });
    return { socket, first, closed };
  }

  it.each(['events', 'task-logs', 'browser', 'devtools', null])('opens the %s socket once', async (mode) => {
    const ticket = await ticketFor(UI_TOKEN, mode);
    const params = { ticket, ...(mode ? { mode } : {}) };
    expect(await open(params).first).toBe('admitted');
    expect(await open(params).first).toBe(1008);
  });

  it('opens only the kind of socket it was issued for', async () => {
    const ticket = await ticketFor(UI_TOKEN, 'events');
    expect(await open({ ticket }).first).toBe(1008);
  });

  it('expires', async () => {
    const ticket = await ticketFor(UI_TOKEN, 'events');
    now += WS_TICKET_TTL_MS;
    expect(await open({ ticket, mode: 'events' }).first).toBe(1008);
  });

  it('does not fall back to a token when the ticket is bad', async () => {
    expect(await open({ ticket: 'nope', token: UI_TOKEN, mode: 'events' }).first).toBe(1008);
  });

  it('still takes the older token parameter', async () => {
    expect(await open({ token: UI_TOKEN, mode: 'events' }).first).toBe('admitted');
  });

  it.each(['revoke', 'token'])('takes unused tickets away at %s, and cuts the sockets opened with one', async (action) => {
    const { id, token } = await register('operator');
    const opened = open({ ticket: await ticketFor(token, 'events'), mode: 'events' });
    expect(await opened.first).toBe('admitted');
    const unused = await ticketFor(token, 'events');
    await app.inject({ method: 'POST', url: `/api/clients/${id}/${action}`, headers: { authorization: `Bearer ${UI_TOKEN}` } });
    await opened.closed;
    expect(await open({ ticket: unused, mode: 'events' }).first).toBe(1008);
  });

  it('gives a read client a ticket for notifications only', async () => {
    const { token } = await register('read');
    expect(await open({ ticket: await ticketFor(token, 'events'), mode: 'events' }).first).toBe('admitted');
    for (const mode of ['task-logs', 'browser', 'devtools', 'terminal', null]) {
      expect((await ask(token, mode)).statusCode).toBe(403);
    }
  });

  it('gives a task token no ticket in either auth mode', async () => {
    expect((await ask(TASK_TOKEN, 'events')).statusCode).toBe(403);
  });

  it('leaves neither the token nor the ticket in the request log', async () => {
    const { token } = await register('operator');
    const ticket = await ticketFor(token, 'events');
    expect(await open({ ticket, mode: 'events' }).first).toBe('admitted');
    expect(await open({ token, mode: 'events' }).first).toBe('admitted');
    const inspector = `/devtools-fe/@abc/devtools_app.html?ws=${encodeURIComponent(`hub/ws?mode=devtools&ticket=${ticket}`)}`;
    await app.inject({ method: 'GET', url: inspector });
    expect(log).toContain('/ws?');
    expect(log).toContain('devtools_app.html');
    expect(log).not.toContain(ticket);
    expect(log).not.toContain(token.split('.')[3]);
    expect(log).not.toContain(UI_TOKEN);
  });
});
