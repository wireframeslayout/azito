import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { AuditLogService } from '../shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../shared/audit/AuditLogRepository';
import { createTokenVerifier } from '../modules/servers/auth/tokenAuth';
import { SqliteClientRepository } from '../modules/clients/SqliteClientRepository';
import { SqlitePairingCodeRepository } from '../modules/clients/SqlitePairingCodeRepository';
import { ClientConnections } from '../modules/clients/ClientConnections';
import { ClientService } from '../modules/clients/ClientService';
import { PairingService } from '../modules/clients/PairingService';
import { PairingAttemptLimiter } from '../modules/clients/PairingAttemptLimiter';
import clientRoutes from '../modules/clients/routes';
import pairingRoutes from '../modules/clients/pairingRoutes';
import { registerAuthHook } from './authHook';

const UI_TOKEN = 'a'.repeat(64);
const TASK_TOKEN = `azt.task.7.${'b'.repeat(64)}`;
const WRONG = '2222-2222';

describe.each([false, true])('pairing (AZITO_SCOPED_AUTH=%s)', (scopedAuthEnabled) => {
  let dir: string;
  let db: SqliteDatabase;
  let app: FastifyInstance;
  let now: number;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'azito-pairing-'));
    db = openDatabase(path.join(dir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
    now = Date.now();
    const clock = () => now;
    const auditLogService = new AuditLogService(new SqliteAuditLogRepository(db));
    const connections = new ClientConnections();
    const clientService = new ClientService(new SqliteClientRepository(db), connections, auditLogService, { deleteByClient: () => undefined });
    const pairingService = new PairingService(new SqlitePairingCodeRepository(db), clientService, new PairingAttemptLimiter(clock), auditLogService, clock);
    app = Fastify();
    registerAuthHook(app, {
      verifyUiToken: createTokenVerifier(UI_TOKEN),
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
    await app.register(pairingRoutes, { pairingService });
  });

  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const issue = (token: string, scope = 'operator') =>
    app.inject({ method: 'POST', url: '/api/pairing-codes', headers: { authorization: `Bearer ${token}` }, payload: { scope } });
  const claim = (code: string, peer = '100.64.0.1', headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/api/pairing/claim', remoteAddress: peer, headers, payload: { code, name: 'phone', kind: 'mobile' } });
  const statusOf = async (id: number) =>
    (await app.inject({ method: 'GET', url: `/api/pairing-codes/${id}`, headers: { authorization: `Bearer ${UI_TOKEN}` } })).json();
  const me = async (token: string) =>
    (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } })).json();

  it('registers the device with the scope of the code and hands it a token', async () => {
    const issued = (await issue(UI_TOKEN, 'read')).json();
    expect(issued.code).toMatch(/^[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/);
    expect(issued.ttlSeconds).toBe(300);
    const res = await claim(` ${issued.code.toLowerCase().replace('-', ' ')} `);
    expect(res.statusCode).toBe(200);
    expect(res.json().client).toMatchObject({ name: 'phone', kind: 'mobile', scope: 'read' });
    expect(await me(res.json().token)).toMatchObject({ kind: 'client', client: { id: res.json().client.id, scope: 'read' } });
    expect(await me(UI_TOKEN)).toEqual({ kind: 'operator' });
    expect(await statusOf(issued.id)).toEqual({ status: 'used', clientId: res.json().client.id });
  });

  it('accepts a code typed with a Japanese input method', async () => {
    const { code } = (await issue(UI_TOKEN)).json() as { code: string };
    const fullWidth = [...code.toLowerCase()].map((c) => (c === '-' ? 'ー' : String.fromCharCode(c.charCodeAt(0) + 0xfee0))).join('');
    expect((await claim(fullWidth)).statusCode).toBe(200);
  });

  it('tells a read device which routes it may read, and no one else', async () => {
    const read = (await claim((await issue(UI_TOKEN, 'read')).json().code)).json().token as string;
    const full = (await claim((await issue(UI_TOKEN)).json().code)).json().token as string;
    expect((await me(read)).readableRoutes).toEqual(expect.arrayContaining(['/api/auth/me', '/api/tasks/:id']));
    expect(await me(full)).not.toHaveProperty('readableRoutes');
  });

  it('keeps only the hash of a code', async () => {
    const { code } = (await issue(UI_TOKEN)).json();
    const stored = JSON.stringify([db.prepare('SELECT * FROM pairing_codes').all(), db.prepare('SELECT * FROM audit_log').all()]);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(code.replace('-', ''));
  });

  it('spends a code once', async () => {
    const { code } = (await issue(UI_TOKEN)).json();
    expect((await claim(code)).statusCode).toBe(200);
    expect((await claim(code)).json()).toEqual({ error: 'invalid_code' });
  });

  it('refuses a code after five minutes', async () => {
    const { code, id } = (await issue(UI_TOKEN)).json();
    now += 5 * 60 * 1000;
    expect((await claim(code)).statusCode).toBe(400);
    expect((await statusOf(id)).status).toBe('expired');
  });

  it('keeps one code at a time', async () => {
    const first = (await issue(UI_TOKEN)).json();
    const second = (await issue(UI_TOKEN)).json();
    expect((await claim(first.code)).statusCode).toBe(400);
    expect((await statusOf(first.id)).status).toBe('replaced');
    expect((await claim(second.code)).statusCode).toBe(200);
  });

  it('makes a peer wait after five wrong entries, even with the right code', async () => {
    const { code } = (await issue(UI_TOKEN)).json();
    for (let i = 0; i < 5; i++) expect((await claim(WRONG)).statusCode).toBe(400);
    const limited = await claim(code);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: 'too_many_attempts', retryAfterSeconds: 300 });
    expect((await claim(code, '100.64.0.2')).statusCode).toBe(200);
  });

  it('gives a code up after twenty wrong entries from anyone', async () => {
    const { code, id } = (await issue(UI_TOKEN)).json();
    for (let i = 0; i < 20; i++) expect((await claim(WRONG, `100.64.1.${i}`)).statusCode).toBe(400);
    expect((await claim(code)).statusCode).toBe(400);
    expect((await statusOf(id)).status).toBe('exhausted');
  });

  it('tells peers behind a local proxy apart, and ignores the header from anyone else', async () => {
    await issue(UI_TOKEN);
    for (let i = 0; i < 5; i++) await claim(WRONG, '127.0.0.1', { 'x-forwarded-for': '100.64.0.9' });
    expect((await claim(WRONG, '127.0.0.1', { 'x-forwarded-for': '100.64.0.9' })).statusCode).toBe(429);
    expect((await claim(WRONG, '127.0.0.1', { 'x-forwarded-for': '100.64.0.10' })).statusCode).toBe(400);
    for (let i = 0; i < 5; i++) await claim(WRONG, '100.64.0.20', { 'x-forwarded-for': `10.0.0.${i}` });
    expect((await claim(WRONG, '100.64.0.20', { 'x-forwarded-for': '10.0.0.99' })).statusCode).toBe(429);
  });

  it('issues codes to the UI token only', async () => {
    const { code } = (await issue(UI_TOKEN)).json();
    const { token } = (await claim(code)).json();
    expect((await issue(token)).statusCode).toBe(403);
    expect((await issue(TASK_TOKEN)).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/pairing-codes', payload: { scope: 'operator' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/pairing-codes/1' })).statusCode).toBe(401);
  });

  it('rejects a malformed claim', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/pairing/claim', payload: { code: 'x', name: '', kind: 'toaster' } });
    expect(res.statusCode).toBe(400);
  });
});
