import path from 'path';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import type { Session } from './Session';

export interface ConversationFilesDeps {
  transportFactory: TransportFactory;
  transcriptSourceProvider: TranscriptSourceProvider;
  /** The hub user's home. */
  homeDir: string;
}

/** Whether the harness already has a file for this conversation on the server. Rejects when that cannot be told. */
export function conversationFiles(deps: ConversationFilesDeps): (server: ServerConfig, session: Session) => Promise<boolean> {
  return async (server, session) => {
    // Claude Code has not been run there yet: it has no conversations, and makes its folder when it starts.
    const files = deps.transportFactory.getTransport(server).files();
    if ((await files.stat(session.configDir ?? path.join(deps.homeDir, '.claude'))) === null) return false;
    const source = deps.transcriptSourceProvider.forServer(server, session.configDir)?.find((s) => s.agentType === 'claude');
    if (!source?.sessionExists) throw new Error(`The conversation files of ${server.name} cannot be read`);
    return source.sessionExists(session.harnessSessionId);
  };
}
