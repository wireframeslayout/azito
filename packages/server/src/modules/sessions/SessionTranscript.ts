import type { ServerConfig } from '../servers/Server';
import { toReadBeforeResponse, toReadResponse, withNotices } from '../transcripts/readResponse';
import type { ReadSessionBeforeResult, ReadSessionResult } from '../transcripts/sources/TranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { conversationHarness } from './harness/conversationHarnesses';
import { SessionError, type Session } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import { conversationKey } from './startMode';
import type { AttachmentFolders } from './attachmentFolders';

export interface SessionTranscriptDeps {
  sessions: Pick<SqliteSessionRepository, 'find' | 'conversations' | 'markSeen'>;
  turns: Pick<SqliteTurnRepository, 'isNoticeTurn'>;
  server(name: string): ServerConfig | null;
  attachmentFolders: Pick<AttachmentFolders, 'ofSession'>;
  transcriptSourceProvider: TranscriptSourceProvider;
}

export interface TranscriptRead {
  /** The conversation's ID now or one it had before; not set: the one now. */
  conversation?: string;
  offset?: number;
  before?: number;
}

/** The configuration folder of a conversation the row is in or was in before; undefined when it never had that ID. */
export function configDirOfConversation(
  sessions: Pick<SqliteSessionRepository, 'conversations'>, session: Session, id: string,
): string | null | undefined {
  if (id === session.harnessSessionId) return session.configDir;
  return sessions.conversations(session.id).find((c) => c.harnessSessionId === id)?.configDir;
}

/**
 * The text of a headless conversation, read where the conversation is: its server and its configuration folder, both from
 * the ledger. A conversation not known to have had a file reads as empty; one that had and has none now is an error.
 */
export class SessionTranscript {
  constructor(private readonly deps: SessionTranscriptDeps) {}

  async read(sessionId: number, { conversation, offset, before }: TranscriptRead): Promise<ReadSessionResult | ReadSessionBeforeResult> {
    const session = this.deps.sessions.find(sessionId);
    if (!session) throw new SessionError(404, 'session_not_found', 'No such conversation');
    const { records } = conversationHarness(session.harness);
    const id = conversation ?? session.harnessSessionId;
    const configDir = configDirOfConversation(this.deps.sessions, session, id);
    if (configDir === undefined) throw new SessionError(404, 'conversation_not_found', 'This conversation never had that ID');
    const folders = this.deps.attachmentFolders.ofSession(session.id);
    const server = this.deps.server(session.serverName);
    const source = server && this.deps.transcriptSourceProvider.forConversation(server, records.agent, configDir);
    if (!source) throw new SessionError(501, 'unsupported_server', `The conversation files of ${session.serverName} cannot be read`);
    const isNotice = (commandId: string) => this.deps.turns.isNoticeTurn(commandId);

    // Text that was shown had a file, however it was written (a CLI, a turn that was cut off): its loss is said, not shown as empty.
    const wasRead = () => this.deps.sessions.markSeen(session.id, { harnessSessionId: id, configDir });

    if (before !== undefined) {
      const older = await source.readSessionBefore(id, before, folders);
      if (older) {
        wasRead();
        return toReadBeforeResponse(withNotices(older, isNotice));
      }
      this.assertNeverWritten(session, id, configDir);
      return { entries: [], prevOffset: 0, hasOlder: false };
    }
    const read = await source.readSession(id, offset, folders);
    if (read) {
      wasRead();
      return toReadResponse(withNotices(read, isNotice));
    }
    this.assertNeverWritten(session, id, configDir);
    return { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false };
  }

  private assertNeverWritten(session: Session, id: string, configDir: string | null): void {
    if (!session.seenConversations.includes(conversationKey(id, configDir))) return;
    const folder = configDir ?? conversationHarness(session.harness).records.folderNoun;
    throw new SessionError(404, 'conversation_missing', `The conversation's file was not found in ${folder}`);
  }
}
