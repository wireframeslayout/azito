import { hostPathFor } from '@azito/shared';
import { workerStartsAsProgram } from '../../shared/os/hostFeature';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { SessionError } from './Session';

/** The folder Claude Code keeps its things in on a server, for a conversation that names none. */
export interface ClaudeFolder {
  folder: string;
  /** The one an agent server's own environment names (what is started there is given it); null when none is named. */
  named: string | null;
  /** What a program started there without a shell would inherit, as far as the hub knows it (its own environment). */
  inherited: string | null;
  /** The server starts a program without a shell (Windows), where a variable cannot be taken away. */
  asProgram: boolean;
}

export type ClaudeFolderOf = (server: ServerConfig) => Promise<ClaudeFolder>;

/** `localConfigDir`: what the hub's own environment names, for this machine. */
export function claudeFolders(transportFactory: TransportFactory, localConfigDir: string | null): ClaudeFolderOf {
  return async (server) => {
    const agent = server.type === 'agent' ? await agentClaudeHome(transportFactory, server) : null;
    const named = agent?.configDir ?? null;
    const own = server.type === 'agent' ? null : localConfigDir;
    // What a program would get although nothing names it: the hub's environment here, a variable kept on a Windows agent.
    const inherited = own ?? (named === null ? agent?.persisted ?? null : null);
    const folder = named ?? own ?? hostPathFor(transportFactory.getTransport(server).files().platform).join(await transportFactory.hostHomeDir(server), '.claude');
    return { folder, named, inherited, asProgram: workerStartsAsProgram(transportFactory.hostProfileFor(server)) };
  };
}

/** The folder a conversation is kept under on a server; `configDir`: the one the conversation names. */
export async function claudeHomeOf(
  transportFactory: TransportFactory, claudeFolder: ClaudeFolderOf, server: ServerConfig, configDir: string | null,
): Promise<string> {
  // An agent server's own environment may name the folder: what is started there is given the same one.
  const named = configDir ?? (server.type === 'agent' ? (await claudeFolder(server)).named : null);
  return named ?? hostPathFor(transportFactory.getTransport(server).files().platform).join(await transportFactory.hostHomeDir(server), '.claude');
}

/** What the agent's own environment names (`CLAUDE_CONFIG_DIR`); null for the default folder. */
export async function agentClaudeConfigDir(transportFactory: TransportFactory, server: ServerConfig): Promise<string | null> {
  return (await agentClaudeHome(transportFactory, server)).configDir;
}

/** `persisted`: a Windows agent's: `CLAUDE_CONFIG_DIR` as kept for the user or the machine; null elsewhere. */
async function agentClaudeHome(transportFactory: TransportFactory, server: ServerConfig): Promise<{ configDir: string | null; persisted: string | null }> {
  const { status, body } = await transportFactory.getAgentTransport(server).runnerCall('claude-home', {});
  if (status === 404) throw new SessionError(409, 'agent_outdated', `The agent on ${server.name} is too old for chat: update it`);
  if (status !== 200) throw new Error(`The agent on ${server.name} could not say where Claude Code keeps its things (${status})`);
  return body as { configDir: string | null; persisted: string | null };
}
