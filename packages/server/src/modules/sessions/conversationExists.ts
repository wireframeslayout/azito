import { hostPathFor } from '@azito/shared';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { TranscriptAgentOutdatedError } from '../transcripts/sources/AgentTranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import type { ClaudeFolderOf } from './claudeFolder';
import { SessionError, type Session } from './Session';

export interface ConversationFilesDeps {
  transportFactory: TransportFactory;
  transcriptSourceProvider: TranscriptSourceProvider;
  claudeFolder: ClaudeFolderOf;
}

/** Whether the harness already has a file for this conversation on the server. Rejects when that cannot be told. */
export function conversationFiles(deps: ConversationFilesDeps): (server: ServerConfig, session: Pick<Session, 'configDir' | 'harnessSessionId'>) => Promise<boolean> {
  return async (server, session) => {
    // Claude Code has not been run there yet: it has no conversations, and makes its folder when it starts.
    const files = deps.transportFactory.getTransport(server).files();
    // An agent server's own environment may name the folder: what is started there is given the same one.
    const named = session.configDir ?? (server.type === 'agent' ? (await deps.claudeFolder(server)).named : null);
    const home = named ?? hostPathFor(files.platform).join(await deps.transportFactory.hostHomeDir(server), '.claude');
    if ((await files.stat(home)) === null) return false;
    const source = deps.transcriptSourceProvider.forConversation(server, session.configDir);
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
