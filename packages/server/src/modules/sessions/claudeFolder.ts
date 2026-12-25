import { hostPathFor } from '@azito/shared';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { SessionError } from './Session';

/** The folder Claude Code keeps its things in on a server, for a conversation that names none. */
export interface ClaudeFolder {
  folder: string;
  /** The one an agent server's own environment names (what is started there is given it); null when none is named. */
  named: string | null;
}

export type ClaudeFolderOf = (server: ServerConfig) => Promise<ClaudeFolder>;

/** `localConfigDir`: what the hub's own environment names, for this machine. */
export function claudeFolders(transportFactory: TransportFactory, localConfigDir: string | null): ClaudeFolderOf {
  return async (server) => {
    const named = server.type === 'agent' ? await agentClaudeConfigDir(transportFactory, server) : null;
    const own = server.type === 'agent' ? null : localConfigDir;
    const folder = named ?? own ?? hostPathFor(transportFactory.getTransport(server).files().platform).join(await transportFactory.hostHomeDir(server), '.claude');
    return { folder, named };
  };
}

/** What the agent's own environment names (`CLAUDE_CONFIG_DIR`); null for the default folder. */
export async function agentClaudeConfigDir(transportFactory: TransportFactory, server: ServerConfig): Promise<string | null> {
  const { status, body } = await transportFactory.getAgentTransport(server).runnerCall('claude-home', {});
  if (status === 404) throw new SessionError(409, 'agent_outdated', `The agent on ${server.name} is too old for chat: update it`);
  if (status !== 200) throw new Error(`The agent on ${server.name} could not say where Claude Code keeps its things (${status})`);
  return (body as { configDir: string | null }).configDir;
}
