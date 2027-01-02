import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import type { SystemUpdateService } from './SystemUpdateService';
import type { UpdateChannelResolver } from './UpdateChannelResolver';
import type { MisaoServiceService } from './misao/MisaoServiceService';
import { isReleaseTag } from './hubVersion';
import { requireOperator } from '../../shared/auth/requireOperator';
import { runMisaoOperation } from './misao/misaoRouteSupport';
import { registerRoute } from '../../shared/http/registerRoute';

interface SystemRouteOptions {
  systemUpdateService: SystemUpdateService;
  channelResolver: UpdateChannelResolver;
  misaoService: MisaoServiceService;
}

const systemRoutes: FastifyPluginCallback<SystemRouteOptions> = (fastify, opts, done) => {
  const { systemUpdateService, channelResolver, misaoService } = opts;

  registerRoute(fastify, 'GET /api/system/update/status', async () => {
    return systemUpdateService.getStatus();
  });

  registerRoute(fastify, 'POST /api/system/update', async (request, reply) => {
    const { version } = (request.body ?? {}) as { version?: string };
    if (version !== undefined) {
      if (typeof version !== 'string' || !isReleaseTag(version)) {
        return reply.status(400).send({ error: '無効なバージョン形式です' });
      }
    }
    const result = await systemUpdateService.startUpdate(version);
    if (!result.started) {
      return reply.status(409).send({ error: result.error, ...(result.code ? { code: result.code } : {}), ...(result.retryAt !== undefined ? { retryAt: result.retryAt } : {}), ...(result.activeWork ? { activeWork: result.activeWork } : {}) });
    }
    return reply.status(202).send({ started: true });
    // Replaces the hub's own program: a task key is refused in compat mode too.
  }, { preHandler: requireOperator('system.update') });

  registerRoute(fastify, 'GET /api/system/update/progress', async () => {
    return systemUpdateService.getProgress();
  });

  registerRoute(fastify, 'GET /api/system/update/channel', async () => {
    return { channel: channelResolver.resolveChannel() };
  });

  registerRoute(fastify, 'PUT /api/system/update/channel', async (request, reply) => {
    const { channel } = (request.body ?? {}) as { channel?: string };
    if (channel !== 'stable' && channel !== 'rc') {
      return reply.status(400).send({ error: "channel must be 'stable' or 'rc'" });
    }
    channelResolver.updateChannelKind(channel);
    systemUpdateService.clearCache();
    return { channel: channel as 'stable' | 'rc' };
  });

  registerRoute(fastify, 'GET /api/system/update/versions', async () => {
    return systemUpdateService.fetchAvailableVersions();
  });

  // ── misao service ──
  // The daemon is its own service next to the hub; its panes die when it stops. Nothing here runs on a schedule or as
  // part of a hub update: install / start / update are explicit user actions, and update must say so in the body.

  registerRoute(fastify, 'GET /api/system/misao', async () => misaoService.status());

  // These three can end every pane, so they require the operator principal themselves, in both auth modes.
  const operatorOnly = requireOperator('system.misao');

  registerRoute(fastify, 'POST /api/system/misao/install', async (request, reply) => {
    const replaceSocketSetting = (request.body as { replaceSocketSetting?: boolean } | undefined)?.replaceSocketSetting === true;
    return runMisaoOperation(reply, () => misaoService.install({ replaceSocketSetting }));
  }, { preHandler: operatorOnly });

  registerRoute(fastify, 'POST /api/system/misao/start', async (_request, reply) => runMisaoOperation(reply, () => misaoService.start()), { preHandler: operatorOnly });

  registerRoute(fastify, 'POST /api/system/misao/update', async (request, reply) => {
    if ((request.body as { closeAllPanes?: boolean } | undefined)?.closeAllPanes !== true) {
      return reply.status(400).send({ error: 'Updating misao stops the daemon and closes every pane; send { "closeAllPanes": true } to confirm.', code: 'usage' });
    }
    return runMisaoOperation(reply, () => misaoService.update());
  }, { preHandler: operatorOnly });

  done();
};

export default systemRoutes;
