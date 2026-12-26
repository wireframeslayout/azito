import type { FastifyPluginCallback } from 'fastify';
import type { SqlitePushSubscriptionRepository } from './SqlitePushSubscriptionRepository';
import type { SqliteAgentWatchRepository } from './SqliteAgentWatchRepository';
import type { PushNotificationService } from './push/PushNotificationService';
import type { VapidKeys } from './push/VapidKeyManager';
import { getPushMessage } from './push/pushCatalog';
import { stripPaneSuffix } from '@azito/shared';
import type { IWindowRepository } from '../windows/Window';
import { registerRoute } from '../../shared/http/registerRoute';

const ALLOWED_PUSH_HOSTS = [
  /\.googleapis\.com$/,
  /\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
  /\.push\.apple\.com$/,
];

function validatePushEndpoint(endpoint: string): string | null {
  let url: URL;
  try { url = new URL(endpoint); } catch { return 'Invalid endpoint URL'; }
  if (url.protocol !== 'https:') return 'endpoint must be https';
  if (!ALLOWED_PUSH_HOSTS.some((re) => re.test(url.hostname))) return 'Unsupported push service host';
  return null;
}

export interface NotificationRouteOptions {
  pushSubRepo: SqlitePushSubscriptionRepository;
  pushService: PushNotificationService;
  vapidKeys: VapidKeys;
  agentWatchRepo: SqliteAgentWatchRepository;
  windowRepo?: IWindowRepository;
}

const notificationRoutes: FastifyPluginCallback<NotificationRouteOptions> = (fastify, opts, done) => {
  const { pushSubRepo, pushService, vapidKeys, agentWatchRepo, windowRepo } = opts;

  // GET /api/notifications/vapid-public-key
  registerRoute(fastify, 'GET /api/notifications/vapid-public-key', async () => {
    return { publicKey: vapidKeys.publicKey };
  });

  // POST /api/notifications/subscribe
  registerRoute(fastify, 'POST /api/notifications/subscribe', async (request, reply) => {
    const body = request.body as {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
      lang?: string;
    };

    const endpoint = body.endpoint;
    const p256dh = body.keys?.p256dh;
    const auth = body.keys?.auth;

    if (!endpoint || !p256dh || !auth) {
      return reply.status(400).send({ error: 'Invalid subscription: endpoint, keys.p256dh, keys.auth required' });
    }

    const endpointErr = validatePushEndpoint(endpoint);
    if (endpointErr) return reply.status(400).send({ error: endpointErr });
    if (p256dh.length > 200 || auth.length > 100) return reply.status(400).send({ error: 'Invalid key length' });
    const lang = body.lang === 'ja' ? 'ja' : 'en';

    try {
      const clientId = request.principal?.class === 'client' ? request.principal.id! : null;
      pushSubRepo.create(endpoint, p256dh, auth, lang, clientId);
      return { ok: true as const };
    } catch (err: unknown) {
      return reply.status(500).send({ error: (err as Error).message });
    }
  });

  // DELETE /api/notifications/unsubscribe
  registerRoute(fastify, 'DELETE /api/notifications/unsubscribe', async (request, reply) => {
    const { endpoint } = request.body as { endpoint?: string };
    if (!endpoint) {
      return reply.status(400).send({ error: 'endpoint required' });
    }
    try {
      pushSubRepo.deleteByEndpoint(endpoint);
      return { ok: true as const };
    } catch (err: unknown) {
      return reply.status(500).send({ error: (err as Error).message });
    }
  });

  // POST /api/notifications/test
  registerRoute(fastify, 'POST /api/notifications/test', async (request, reply) => {
    const subs = pushSubRepo.findAll();
    if (subs.length === 0) {
      return reply.status(400).send({ error: 'No push subscriptions registered' });
    }
    const result = await pushService.sendToAll(subs, (sub) => ({
      ...getPushMessage(sub.lang, 'test'),
      data: { url: '/' },
    }));
    return { ok: result.sent > 0, ...result };
  });

  // GET /api/agent-watches?endpoint=<url-encoded>
  registerRoute(fastify, 'GET /api/agent-watches', async (request, reply) => {
    const { endpoint } = request.query as { endpoint?: string };
    if (!endpoint) {
      return reply.status(400).send({ error: 'endpoint required' });
    }
    const watches = agentWatchRepo.findByEndpoint(endpoint);
    return watches.map((w) => ({ serverName: w.serverName, target: w.target, label: w.label, windowId: w.windowId }));
  });

  // POST /api/agent-watches
  registerRoute(fastify, 'POST /api/agent-watches', async (request, reply) => {
    const body = request.body as { endpoint?: string; serverName?: string; target?: string; label?: string; windowId?: number };
    if (!body.endpoint || !body.serverName || !body.target) {
      if (body.endpoint && body.windowId != null && windowRepo) {
        const win = windowRepo.findById(body.windowId);
        if (!win) return reply.status(404).send({ error: 'Window not found' });
        agentWatchRepo.add(body.endpoint, win.serverName, win.tmuxTarget, body.label ?? null, body.windowId);
        return { ok: true as const };
      }
      return reply.status(400).send({ error: 'endpoint, serverName, target required' });
    }
    agentWatchRepo.add(body.endpoint, body.serverName, stripPaneSuffix(body.target), body.label ?? null, body.windowId);
    return { ok: true as const };
  });

  // DELETE /api/agent-watches
  registerRoute(fastify, 'DELETE /api/agent-watches', async (request, reply) => {
    const body = request.body as { endpoint?: string; serverName?: string; target?: string; windowId?: number };
    if (body.windowId != null && body.endpoint) {
      const watches = agentWatchRepo.findByWindowId(body.windowId);
      for (const w of watches) {
        if (w.endpoint === body.endpoint) agentWatchRepo.deleteById(w.id);
      }
      return { ok: true as const };
    }
    if (!body.endpoint || !body.serverName || !body.target) {
      return reply.status(400).send({ error: 'endpoint, serverName, target required' });
    }
    agentWatchRepo.removeByKey(body.endpoint, body.serverName, stripPaneSuffix(body.target));
    return { ok: true as const };
  });

  done();
};

export default notificationRoutes;
