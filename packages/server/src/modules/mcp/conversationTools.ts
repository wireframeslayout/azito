import type { ConversationTools } from '../sessions/ConversationTools';
import type { Session } from '../sessions/Session';
import type { HubAddress } from './hubAddress';
import { CLI_KEY_INSTANCE, type SessionKeyService } from './SessionKeyService';
import { MESSAGE_TOOL_NAMES } from './messageTools';
import { STEP_REPORT_TOOL } from './stepTools';
import { THREAD_TOOL_NAMES } from './threadTools';
import { MCP_SERVER_NAME, WIKI_TOOL_NAMES } from './wikiTools';

export const SESSION_KEY_ENV = 'AZITO_SESSION_TOKEN';

/** `hubAddress`: asked at every start, so that it is where the hub listens then. */
export function createConversationTools(keys: SessionKeyService, hubAddress: () => HubAddress): ConversationTools {
  const mcpConfig = (url: string, key: string = `\${${SESSION_KEY_ENV}}`): string => JSON.stringify({
    mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: `${url}/api/mcp`, headers: { Authorization: `Bearer ${key}` } } },
  });
  const allowed = (session: Session): string[] => [...WIKI_TOOL_NAMES, ...MESSAGE_TOOL_NAMES, ...(session.forStep ? [STEP_REPORT_TOOL.name] : THREAD_TOOL_NAMES)]
    .map((name) => `mcp__${MCP_SERVER_NAME}__${name}`);
  return {
    grant: (session, runnerInstance, at) => {
      const { url, host } = at ?? hubAddress();
      const key = keys.issue(session, runnerInstance);
      return {
        // On an agent server the key goes into the file, which only its owner reads; here the file names a variable.
        mcpConfig: at ? mcpConfig(url, key) : mcpConfig(url),
        env: at ? ({} as Record<string, string>) : { [SESSION_KEY_ENV]: key },
        allowedTools: allowed(session),
        directHost: host,
      };
    },
    runnerEnded: (sessionId, runnerInstance) => keys.revoke(sessionId, 'runner_ended', runnerInstance),
    archived: (sessionId) => keys.revoke(sessionId, 'archived'),
    runnerAlive: (sessionId, generation, runnerInstance) => keys.extend(sessionId, generation, runnerInstance),
    cliGrant: (session, at) => {
      const { url, host } = at ?? hubAddress();
      return { mcpConfig: mcpConfig(url, keys.issue(session, CLI_KEY_INSTANCE)), allowedTools: allowed(session), directHost: host };
    },
    cliAlive: (sessionId, generation) => keys.extend(sessionId, generation, CLI_KEY_INSTANCE),
    handedBack: (sessionId) => keys.revoke(sessionId, 'handed_back', CLI_KEY_INSTANCE),
  };
}
