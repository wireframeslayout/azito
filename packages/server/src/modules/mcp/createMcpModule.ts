import type { SqliteDatabase } from '../../shared/db/Database';
import type { IServerRepository } from '../servers/Server';
import type { ConversationTools } from '../sessions/ConversationTools';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { createConversationTools } from './conversationTools';
import type { HubAddress } from './hubAddress';
import { wikiInstructions } from './instructions';
import { McpProtocol } from './mcpProtocol';
import type { MessageToolServices } from './messageTools';
import type { StepToolServices } from './stepTools';
import type { ThreadToolServices } from './threadTools';
import { SessionKeyService } from './SessionKeyService';
import { SqliteSessionKeyRepository } from './SqliteSessionKeyRepository';
import type { WikiToolServices } from './wikiTools';

export interface McpModuleDeps {
  db: SqliteDatabase;
  wiki: WikiToolServices;
  messages: MessageToolServices;
  steps: StepToolServices;
  threads: ThreadToolServices;
  serverRepo: IServerRepository;
  hubAddress(): HubAddress;
  holdsRunner(sessionId: number): boolean;
  isOpening(sessionId: number): boolean;
  warn(message: string): void;
}

export interface McpModule {
  keys: SessionKeyService;
  tools: ConversationTools;
  protocol: McpProtocol;
}

export function createMcpModule(deps: McpModuleDeps): McpModule {
  const sessions = new SqliteSessionRepository(deps.db);
  const keys = new SessionKeyService({
    keys: new SqliteSessionKeyRepository(deps.db),
    findSession: (id) => sessions.find(id) ?? null,
    serverExists: (name) => Boolean(deps.serverRepo.findByName(name)),
    holdsRunner: deps.holdsRunner,
    isOpening: deps.isOpening,
    now: () => new Date(),
  });
  return {
    keys,
    tools: createConversationTools(keys, deps.hubAddress),
    protocol: new McpProtocol({
      wiki: deps.wiki,
      messages: deps.messages,
      steps: deps.steps,
      threads: deps.threads,
      instructions: (access) => wikiInstructions(deps.wiki.queries, access, deps.threads.isOffered(access.sessionId)),
      warn: deps.warn,
    }),
  };
}
