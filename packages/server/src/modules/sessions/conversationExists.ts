import type { ServerConfig } from '../servers/Server';
import { TranscriptAgentOutdatedError } from '../transcripts/sources/AgentTranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import type { RecordFolderDeps } from './harness/ConversationHarness';
import { conversationHarness } from './harness/conversationHarnesses';
import { SessionError, type Session } from './Session';

export interface ConversationFilesDeps extends RecordFolderDeps {
  transcriptSourceProvider: TranscriptSourceProvider;
}

/** Whether the harness already has a file for this conversation on the server. Rejects when that cannot be told. */
export function conversationFiles(deps: ConversationFilesDeps): (server: ServerConfig, session: Pick<Session, 'harness' | 'configDir' | 'harnessSessionId'>) => Promise<boolean> {
  return async (server, session) => {
    const { records } = conversationHarness(session.harness);
    const files = deps.transportFactory.getTransport(server).files();
    // The harness has not been run there yet: it has no conversations, and makes its folder when it starts.
    if ((await files.stat(await records.folderOf(deps, server, session.configDir))) === null) return false;
    const source = deps.transcriptSourceProvider.forConversation(server, records.agent, session.configDir);
    if (!source?.sessionExists) throw new Error(`The conversation files of ${server.name} cannot be read`);
    try {
      return await source.sessionExists(session.harnessSessionId);
    } catch (err) {
      // Not "no file": an agent that cannot look would have the conversation made anew.
      if (err instanceof TranscriptAgentOutdatedError) throw new SessionError(409, 'agent_outdated', `The agent on ${server.name} is too old to look for the conversation: update it`);
      throw err;
    }
  };
}
