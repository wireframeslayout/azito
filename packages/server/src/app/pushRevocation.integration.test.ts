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
import { ClientConnections } from '../modules/clients/ClientConnections';
import { ClientService } from '../modules/clients/ClientService';
import clientRoutes from '../modules/clients/routes';
import { SqlitePushSubscriptionRepository } from '../modules/notifications/SqlitePushSubscriptionRepository';
import notificationRoutes from '../modules/notifications/routes';
import { registerAuthHook } from './authHook';

const UI_TOKEN = 'a'.repeat(64);

describe('push subscriptions of a registered device', () => {
  let dir: string;
  let db: SqliteDatabase;
  let app: FastifyInstance;
  let subscriptions: SqlitePushSubscriptionRepository;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'azito-push-revocation-'));
    db = openDatabase(path.join(dir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
    const auditLogService = new AuditLogService(new SqliteAuditLogRepository(db));
    const connections = new ClientConnections();
    subscriptions = new SqlitePushSubscriptionRepository(db);
    const clientService = new ClientService(new SqliteClientRepository(db), connections, auditLogService, subscriptions);
    app = Fastify();
    registerAuthHook(app, {
      verifyUiToken: createTokenVerifier(UI_TOKEN), taskTokenRepo: { verify: () => true }, clients: clientService, connections, sessionKeys: { authenticate: () => null },
      isMediaToken: () => false,
      isDevtoolsPath: () => false, auditLogService, scopedAuthEnabled: false,
    });
    await app.register(clientRoutes, { clientService });
    await app.register(notificationRoutes, {
      pushSubRepo: subscriptions, pushService: {} as never, vapidKeys: { publicKey: 'k', privateKey: 'k' }, agentWatchRepo: {} as never,
    });
  });

  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (url: string, token: string, payload?: object) =>
    app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
  const register = async (name: string) =>
    (await post('/api/clients', UI_TOKEN, { name, kind: 'mobile', scope: 'operator' })).json() as { client: { id: number }; token: string };
  const subscribe = async (token: string, device: string) => {
    const res = await post('/api/notifications/subscribe', token, { endpoint: `https://fcm.googleapis.com/${device}`, keys: { p256dh: 'p', auth: 'a' } });
    expect(res.statusCode).toBe(200);
  };
  const endpoints = () => subscriptions.findAll().map((s) => s.endpoint.split('/').at(-1)).sort();

  it.each(['revoke', 'token'])('ends with the device at %s, and leaves the others', async (action) => {
    const mine = await register('mine');
    const other = await register('other');
    await subscribe(mine.token, 'mine');
    await subscribe(other.token, 'other');
    await subscribe(UI_TOKEN, 'ui');
    await post(`/api/clients/${mine.client.id}/${action}`, UI_TOKEN);
    expect(endpoints()).toEqual(['other', 'ui']);
  });

  it('follows the token the browser last subscribed with', async () => {
    const mine = await register('mine');
    await subscribe(mine.token, 'browser');
    await subscribe(UI_TOKEN, 'browser');
    await post(`/api/clients/${mine.client.id}/revoke`, UI_TOKEN);
    expect(endpoints()).toEqual(['browser']);
  });
});
