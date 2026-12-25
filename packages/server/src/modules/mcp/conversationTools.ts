import type { ConversationTools } from '../sessions/ConversationTools';
import type { HubAddress } from './hubAddress';
import { CLI_KEY_INSTANCE, type SessionKeyService } from './SessionKeyService';
import { MCP_SERVER_NAME, WIKI_TOOL_NAMES } from './wikiTools';

export const SESSION_KEY_ENV = 'AZITO_SESSION_TOKEN';

/** `hubAddress`: asked at every start, so that it is where the hub listens then. */
export function createConversationTools(keys: SessionKeyService, hubAddress: () => HubAddress): ConversationTools {
  const mcpConfig = (url: string, key: string = `\${${SESSION_KEY_ENV}}`): string => JSON.stringify({
    mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: `${url}/api/mcp`, headers: { Authorization: `Bearer ${key}` } } },
  });
  const allowed = (): string[] => WIKI_TOOL_NAMES.map((name) => `mcp__${MCP_SERVER_NAME}__${name}`);
  return {
    grant: (session, runnerInstance) => {
      const { url, host } = hubAddress();
      return {
        mcpConfig: mcpConfig(url),
        env: { [SESSION_KEY_ENV]: keys.issue(session, runnerInstance) },
        allowedTools: allowed(),
        directHost: host,
      };
    },
    runnerEnded: (sessionId, runnerInstance) => keys.revoke(sessionId, 'runner_ended', runnerInstance),
    archived: (sessionId) => keys.revoke(sessionId, 'archived'),
    runnerAlive: (sessionId, generation, runnerInstance) => keys.extend(sessionId, generation, runnerInstance),
    cliGrant: (session) => {
      const { url, host } = hubAddress();
      return { mcpConfig: mcpConfig(url, keys.issue(session, CLI_KEY_INSTANCE)), allowedTools: allowed(), directHost: host };
    },
    cliAlive: (sessionId, generation) => keys.extend(sessionId, generation, CLI_KEY_INSTANCE),
    handedBack: (sessionId) => keys.revoke(sessionId, 'handed_back', CLI_KEY_INSTANCE),
  };
}
