import { attachmentNameOf } from '@azito/shared';
import type { IServerRepository } from '../servers/Server';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { parseMediaId, type MediaRef } from '../transcripts/media/mediaId';
import { MediaTooLargeError } from '../transcripts/media/mediaLimits';
import {
  TranscriptAgentBadResponseError, TranscriptAgentOutdatedError, TranscriptUnreadableError,
} from '../transcripts/sources/AgentTranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { configDirForSession } from '../transcripts/windowConfigDir';
import type { IWindowRepository } from '../windows/Window';
import type { AttachmentFolders } from './attachmentFolders';
import { conversationHarness } from './harness/conversationHarnesses';
import { SessionError } from './Session';
import { configDirOfConversation } from './SessionTranscript';
import type { SqliteSessionRepository } from './SqliteSessionRepository';

/** What a media URL names: a conversation of the chat or the chat of a window, by number, and one `mediaId`. */
export interface ConversationMediaTarget {
  scope: 'session' | 'window';
  id: number;
  mediaId: string;
}

export type ConversationMediaRead =
  | { ok: true; data: Buffer; name: string }
  | { ok: false; status: 404 | 413 | 501 | 502 | 503; error: string };

export interface ConversationMediaDeps {
  sessions: Pick<SqliteSessionRepository, 'find' | 'conversations'>;
  windowRepo: Pick<IWindowRepository, 'findById'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  attachmentFolders: AttachmentFolders;
  sourceProvider: TranscriptSourceProvider;
}

const GONE = { ok: false, status: 404, error: 'media_gone' } as const;

function failureOf(err: unknown): ConversationMediaRead {
  if (err instanceof MediaTooLargeError) return { ok: false, status: 413, error: 'too_large' };
  if (err instanceof AgentUnreachableError) return { ok: false, status: 503, error: 'agent_unreachable' };
  if (err instanceof TranscriptAgentOutdatedError) return { ok: false, status: 501, error: 'agent_outdated' };
  if (err instanceof TranscriptAgentBadResponseError) return { ok: false, status: 502, error: 'agent_bad_response' };
  if (err instanceof TranscriptUnreadableError) return { ok: false, status: 502, error: 'transcript_unreadable' };
  if (err instanceof SessionError && err.code === 'harness_unsupported') return { ok: false, status: 501, error: err.code };
  throw err;
}

/**
 * The bytes of one picture or file of a conversation. Nothing of an earlier look is kept: at every read the conversation,
 * the machine it is on and the folders it may read are looked up again.
 */
export class ConversationMedia {
  constructor(private readonly deps: ConversationMediaDeps) {}

  /** Whether a URL may be made for this: the ID has a form that is read, and what it is asked of is there. */
  exists({ scope, id, mediaId }: ConversationMediaTarget): boolean {
    if (!parseMediaId(mediaId)) return false;
    return scope === 'session' ? this.deps.sessions.find(id) !== null : this.deps.windowRepo.findById(id) !== undefined;
  }

  async read(target: ConversationMediaTarget): Promise<ConversationMediaRead> {
    const ref = parseMediaId(target.mediaId);
    if (!ref) return GONE;
    try {
      const data = target.scope === 'session' ? await this.ofSession(target, ref) : await this.ofWindow(target, ref);
      if (!data) return GONE;
      return { ok: true, data, name: ref.kind === 'attachment' ? attachmentNameOf(ref.name) : 'image' };
    } catch (err) {
      return failureOf(err);
    }
  }

  private async ofSession({ id, mediaId }: ConversationMediaTarget, ref: MediaRef): Promise<Buffer | null> {
    const session = this.deps.sessions.find(id);
    const server = session && this.deps.serverRepo.findByName(session.serverName);
    if (!session || !server) return null;
    if (ref.kind === 'attachment') return this.deps.sourceProvider.readAttachment(server, mediaId, this.deps.attachmentFolders.ofSession(id));
    const configDir = configDirOfConversation(this.deps.sessions, session, ref.conversation);
    if (configDir === undefined) return null;
    return (await this.deps.sourceProvider.forConversation(server, conversationHarness(session.harness).records.agent, configDir)?.readImage(mediaId)) ?? null;
  }

  /** A window's chat reads the conversations of its server, as its transcript does: the ID says which. */
  private async ofWindow({ id, mediaId }: ConversationMediaTarget, ref: MediaRef): Promise<Buffer | null> {
    const window = this.deps.windowRepo.findById(id);
    const server = window && this.deps.serverRepo.findByName(window.serverName);
    if (!window || !server) return null;
    if (ref.kind === 'attachment') return this.deps.sourceProvider.readAttachment(server, mediaId, this.deps.attachmentFolders.ofWindow(id));
    for (const source of this.deps.sourceProvider.forServer(server, configDirForSession(window, ref.conversation)) ?? []) {
      const data = await source.readImage(mediaId);
      if (data) return data;
    }
    return null;
  }
}
