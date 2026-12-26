// What a conversation on an agent server needs to reach the hub's tools, or why it cannot.
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { HubEndpoint } from './ConversationTools';
import type { RemoteCliTarget } from './terminal/cliTools';

/** Why the hub's tools are left out of a conversation, as far as the screen words it. */
export type ToolsUnavailableReason = 'hub_address_local' | 'hub_unreachable' | 'agent_outdated' | 'failed';

export type RemoteHub = { at: HubEndpoint } | { without: ToolsUnavailableReason };

/** `URL` writes an IPv4 address inside IPv6 in hexadecimal (`::ffff:7f00:1`). */
const ITSELF = /^((.+\.)?localhost\.?|127\..*|0\.0\.0\.0|\[::1?\]|\[::ffff:(7f[0-9a-f]{2}:[0-9a-f]+|0:0)\])$/i;

/** The hub's public address as another machine would use it; null when that would be the other machine itself. */
export function remoteHubEndpoint(publicUrl: string): HubEndpoint | null {
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    return null;
  }
  if (ITSELF.test(url.hostname)) return null;
  return { url: publicUrl.replace(/\/+$/, ''), host: url.hostname };
}

/** Asked of the agent before each start: whether it reaches the hub there now. */
export async function reachHubFrom(transportFactory: TransportFactory, server: ServerConfig, at: HubEndpoint | null): Promise<RemoteHub> {
  if (!at) return { without: 'hub_address_local' };
  const { status, body } = await transportFactory.getAgentTransport(server).runnerCall('reach-hub', { url: at.url });
  if (status === 404) return { without: 'agent_outdated' };
  return status === 200 && (body as { reachable: boolean }).reachable ? { at } : { without: 'hub_unreachable' };
}

/** The CLI window of a conversation on an agent server: its `--mcp-config` file is written there by the agent. */
export async function remoteCliTarget(deps: {
  transportFactory: TransportFactory; server: ServerConfig; at: HubEndpoint | null; hubId: string; dbGeneration: number; sessionId: number;
}): Promise<RemoteCliTarget> {
  const hub = await reachHubFrom(deps.transportFactory, deps.server, deps.at);
  if ('without' in hub) return hub;
  return {
    at: hub.at,
    write: async (content) => {
      const { hubId, dbGeneration, sessionId } = deps;
      const { status, body } = await deps.transportFactory.getAgentTransport(deps.server)
        .runnerCall('write-cli-tools', { hubId, dbGeneration, sessionId, content });
      if (status !== 200) throw new Error(`The agent on ${deps.server.name} could not write the tools' file (${status})`);
      return (body as { path: string }).path;
    },
  };
}
