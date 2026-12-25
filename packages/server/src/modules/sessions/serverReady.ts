import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { assertHarnessKnowsConversations } from './harnessGate';
import { agentHostOf, type AgentHostsDeps } from './runnersEverywhere';
import { SessionError } from './Session';

/**
 * Whether a conversation could be started on a server now, asked before the person writes anything and before a message is
 * accepted. This machine's runners and hooks come with the hub; an agent server is asked.
 */
export async function assertServerReady(
  deps: AgentHostsDeps & { transportFactory: TransportFactory; harnessPrefix: string }, server: ServerConfig,
): Promise<void> {
  if (server.type !== 'agent') return;
  try {
    await agentHostOf(deps, server).assertReady();
    await assertHarnessKnowsConversations(deps.transportFactory.getTransport(server).files(), deps.harnessPrefix, server.name);
  } catch (err) {
    if (err instanceof AgentUnreachableError) throw new SessionError(409, 'server_unreachable', `${server.name} cannot be reached`);
    throw err;
  }
}
