import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ConversationHarness } from './harness/ConversationHarness';
import { agentHostOf, type AgentHostsDeps } from './runnersEverywhere';
import { SessionError } from './Session';

/**
 * Whether a conversation could be started on a server now, asked before the person writes anything and before a message is
 * accepted. This machine's runners and hooks come with the hub; an agent server is asked.
 */
export async function assertServerReady(
  deps: AgentHostsDeps & { transportFactory: TransportFactory; harnessPrefix: string }, server: ServerConfig, harness: ConversationHarness,
): Promise<void> {
  if (server.type !== 'agent') return;
  try {
    const host = agentHostOf(deps, server);
    await host.assertReady();
    if (!harness.everyAgentRunsIt) await host.assertHarness(harness.name);
    await harness.assertServerReady(deps.transportFactory.getTransport(server).files(), deps.harnessPrefix, server.name);
  } catch (err) {
    if (err instanceof AgentUnreachableError) throw new SessionError(409, 'server_unreachable', `${server.name} cannot be reached`);
    throw err;
  }
}
