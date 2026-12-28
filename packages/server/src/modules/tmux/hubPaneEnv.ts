import type { ServerConfig } from '../servers/Server';
import { ISOLATION_HUB_SECRET_MASK } from '../../shared/auth/isolationMaskedEnv';

/** Hub endpoint and credential every new pane is given, resolved once at startup (the boundary). */
export interface HubPaneEnvConfig {
  /** URL remote servers use to reach the hub. */
  publicUrl: string;
  /** Loopback URL of this hub (`http://127.0.0.1:<port>`). */
  localUrl: string;
  webhookToken: string;
  /**
   * The hub's harness prefix ('' = none), resolved once at the boundary (app/wiring.ts). Every pane gets it as AZITO_PREFIX so that
   * harness/bin/azitoctl and azs read azitoctl[-<prefix>].env of THIS hub, not the unprefixed one of another hub on the same host (#528).
   */
  harnessPrefix: string;
}

/**
 * URL that panes on `server` should use to reach the hub.
 *
 * Panes on the hub's own machine get the loopback URL: a host does not
 * necessarily reach itself through its public address. With `tailscale serve`
 * on WSL2, for instance, the MagicDNS name resolves but the connection to the
 * host's own Tailscale IP never completes, so supervisors launched there could
 * never register and every supervised window timed out. Remote servers keep
 * the public URL, which is the only address that works for them.
 */
export function hubUrlForServer(config: HubPaneEnvConfig, server: Pick<ServerConfig, 'type'>): string {
  return server.type === 'local' ? config.localUrl : config.publicUrl;
}

/**
 * Env every new pane receives, whatever the mux driver. Isolated servers must NOT receive hub secrets
 * (isolationDoctor checks for their absence), so AZITO_WEBHOOK_TOKEN is only passed to non-isolated ones.
 * Driver-independent so that tmux (`-e`) and misao (`env` / `ephemeralEnv`) follow exactly the same rule.
 * A misao pane does not get the hub's env (only what is passed here), but it does inherit the misao daemon's own env.
 */
export function hubPaneEnv(config: HubPaneEnvConfig, server: Pick<ServerConfig, 'name' | 'type' | 'isolationIntent'>): Record<string, string> {
  // AZITO_PREFIX is passed even when empty: an empty value overrides one inherited from the tmux session / the misao daemon.
  const env: Record<string, string> = {
    AZITO_URL: hubUrlForServer(config, server),
    AZITO_PREFIX: config.harnessPrefix,
    // For `azito-message.mjs`, so that it works without a server name in `~/.azito/azitoctl[-<prefix>].env`. Not
    // `AZITO_SERVER_NAME`: the hooks take URL, token and that name from the environment once all three are there, and
    // would stop reading the env file of their own hub.
    AZITO_PANE_SERVER_NAME: server.name,
  };
  if (!server.isolationIntent) env.AZITO_WEBHOOK_TOKEN = config.webhookToken;
  return env;
}

/**
 * The env a new pane is created with: the hub env, then the caller's env on top, then — for an isolated server —
 * the credential mask last, so that neither a caller nor an inherited value (the daemon's or the tmux session's
 * env) can put a hub credential into an isolated pane.
 */
export function composePaneEnv(
  config: HubPaneEnvConfig,
  server: Pick<ServerConfig, 'name' | 'type' | 'isolationIntent'>,
  extra: Record<string, string> | undefined,
): Record<string, string> {
  return withIsolationMask(server, { ...hubPaneEnv(config, server), ...extra });
}

/** `env` with, on an isolated server, the credential mask laid over it last (a no-op copy otherwise). */
export function withIsolationMask(server: Pick<ServerConfig, 'isolationIntent'>, env: Record<string, string>): Record<string, string> {
  return server.isolationIntent ? { ...env, ...ISOLATION_HUB_SECRET_MASK } : { ...env };
}
