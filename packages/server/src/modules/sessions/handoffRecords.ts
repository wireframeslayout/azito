import type { ServerConfig } from '../servers/Server';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { conversationHarness } from './harness/conversationHarnesses';
import { mayHaveSchedules } from './scheduledInRecord';
import type { Session } from './Session';

type Conversation = Pick<Session, 'id' | 'harness' | 'harnessSessionId' | 'configDir'>;

export interface HandoffRecords {
  /** Where the conversation's record ends now (bytes); null when that cannot be told. */
  end(server: ServerConfig, conversation: Conversation): Promise<number | null>;
  /** Whether what the record says from `from` on may have made a schedule; also true when it cannot be read. */
  mayHaveSchedules(server: ServerConfig, conversation: Conversation, from: number): Promise<boolean>;
}

/** What a handover to a CLI window and back reads in a conversation's record. */
export function handoffRecords(provider: TranscriptSourceProvider, warn: (message: string) => void): HandoffRecords {
  const sourceOf = (server: ServerConfig, conversation: Conversation) => (
    provider.forConversation(server, conversationHarness(conversation.harness).records.agent, conversation.configDir)
  );
  const say = (conversation: Conversation) => (reason: string): void => (
    warn(`[sessions] conversation ${conversation.id}: what its CLI scheduled cannot be told: ${reason}`)
  );
  return {
    async end(server, conversation) {
      try {
        const read = await sourceOf(server, conversation)?.readSession(conversation.harnessSessionId);
        if (read) return read.nextOffset;
        say(conversation)('the record was not found');
      } catch (err) {
        say(conversation)(err instanceof Error ? err.message : String(err));
      }
      return null;
    },
    async mayHaveSchedules(server, conversation, from) {
      const source = sourceOf(server, conversation);
      if (source) return mayHaveSchedules(source, conversation.harnessSessionId, from, say(conversation));
      say(conversation)(`the conversation files of ${server.name} cannot be read`);
      return true;
    },
  };
}
