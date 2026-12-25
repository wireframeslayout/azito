import type { ConversationTools } from '../sessions/ConversationTools';
import type { HubAddress } from './hubAddress';
import type { SessionKeyService } from './SessionKeyService';
import { MCP_SERVER_NAME, WIKI_TOOL_NAMES } from './wikiTools';

export const SESSION_KEY_ENV = 'AZITO_SESSION_TOKEN';

/** `hubAddress`: asked at every start, so that it is where the hub listens then. */
export function createConversationTools(keys: SessionKeyService, hubAddress: () => HubAddress): ConversationTools {
  const mcpConfig = (url: string): string => JSON.stringify({
    mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: `${url}/api/mcp`, headers: { Authorization: `Bearer \${${SESSION_KEY_ENV}}` } } },
  });
  return {
    grant: (session, runnerInstance) => {
      const { url, host } = hubAddress();
      return {
        mcpConfig: mcpConfig(url),
        env: { [SESSION_KEY_ENV]: keys.issue(session, runnerInstance) },
        allowedTools: WIKI_TOOL_NAMES.map((name) => `mcp__${MCP_SERVER_NAME}__${name}`),
        directHost: host,
      };
    },
    runnerEnded: (sessionId, runnerInstance) => keys.revoke(sessionId, 'runner_ended', runnerInstance),
    archived: (sessionId) => keys.revoke(sessionId, 'archived'),
    runnerAlive: (sessionId, generation, runnerInstance) => keys.extend(sessionId, generation, runnerInstance),
  };
}
