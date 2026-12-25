import type { ConversationTools } from '../sessions/ConversationTools';
import type { SessionKeyService } from './SessionKeyService';
import { MCP_SERVER_NAME, WIKI_TOOL_NAMES } from './wikiTools';

export const SESSION_KEY_ENV = 'AZITO_SESSION_TOKEN';

/** `hubUrl`: where `claude` on the hub's machine reaches the hub (the same as the hooks of its panes). */
export function createConversationTools(keys: SessionKeyService, hubUrl: string): ConversationTools {
  const mcpConfig = JSON.stringify({
    mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: `${hubUrl}/api/mcp`, headers: { Authorization: `Bearer \${${SESSION_KEY_ENV}}` } } },
  });
  return {
    grant: (session, runnerInstance) => ({
      mcpConfig,
      env: { [SESSION_KEY_ENV]: keys.issue(session, runnerInstance) },
      allowedTools: WIKI_TOOL_NAMES.map((name) => `mcp__${MCP_SERVER_NAME}__${name}`),
    }),
    runnerEnded: (sessionId, runnerInstance) => keys.revoke(sessionId, 'runner_ended', runnerInstance),
    archived: (sessionId) => keys.revoke(sessionId, 'archived'),
    runnerAlive: (sessionId) => keys.extend(sessionId),
  };
}
