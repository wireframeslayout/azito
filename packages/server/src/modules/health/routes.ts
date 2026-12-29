import type { FastifyPluginCallback } from 'fastify';
import { API_FEATURES, API_VERSION } from '@azito/contract';
import { registerRoute } from '../../shared/http/registerRoute';
import { getHubVersion, getReleaseInfo } from '../../shared/releaseInfo';
import type { DeployModeDetector } from '../system/DeployModeDetector';

interface HealthRouteOptions {
  deployModeDetector: DeployModeDetector;
  // Issue #28 third-party review Important finding: the frontend previously
  // had no way to tell whether scoped authorization (AZITO_SCOPED_AUTH) is
  // actually enforced or the hub is still in compat mode (a UI token is
  // deliberately injected into every task pane's env) — surfaced here
  // instead of a new endpoint, since /api/health is already an unauthenticated,
  // polled-at-startup source of hub-wide capability flags (see deployMode
  // above). See TaskOwnedPaneBadge.tsx for the one consumer.
  scopedAuthEnabled: boolean;
}

const healthRoutes: FastifyPluginCallback<HealthRouteOptions> = (fastify, opts, done) => {
  const { deployModeDetector, scopedAuthEnabled } = opts;

  registerRoute(fastify, 'GET /api/health', async () => {
    const release = getReleaseInfo();
    return {
      status: 'ok' as const,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      version: getHubVersion(),
      apiVersion: API_VERSION,
      features: [...API_FEATURES],
      deployMode: deployModeDetector.detect(),
      scopedAuthEnabled,
      ...(release && {
        commit: release.commit,
        bundleHash: release.bundleHash,
      }),
    };
  });

  done();
};

export default healthRoutes;
