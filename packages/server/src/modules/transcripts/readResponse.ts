import type { FastifyReply } from 'fastify';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { TranscriptAgentBadResponseError, TranscriptAgentOutdatedError, TranscriptUnreadableError } from './sources/AgentTranscriptSource';
import type { ReadSessionBeforeResult, ReadSessionResult, TranscriptEntry } from './sources/TranscriptSource';

/**
 * 会話ログの読み取り先（エージェントサーバー）に届かない／古いエージェントのときの応答。それ以外の例外は
 * そのまま投げる。503 / 501 の error 文字列は resolve-window の reason と同じで、フロントが区別して表示する。
 */
export function replyHostReadError(err: unknown, reply: FastifyReply): FastifyReply {
  if (err instanceof AgentUnreachableError) return reply.status(503).send({ error: 'agent_unreachable' });
  if (err instanceof TranscriptAgentOutdatedError) return reply.status(501).send({ error: 'agent_outdated' });
  if (err instanceof TranscriptAgentBadResponseError) return reply.status(502).send({ error: 'agent_bad_response' });
  if (err instanceof TranscriptUnreadableError) return reply.status(502).send({ error: 'transcript_unreadable' });
  throw err;
}

/**
 * 読み取り結果から、クライアントへ返すフィールドを明示的に組み立てる。source（特にエージェント経由）の
 * 戻り値をそのまま展開すると、ハブが InteractionMonitor から付ける pendingInteraction / pendingQuestion
 * のようなハブ固有のフィールドを、source 側が偽装して素通りさせられる。
 */
export function toReadResponse(result: ReadSessionResult): ReadSessionResult {
  return {
    entries: result.entries,
    nextOffset: result.nextOffset,
    truncated: result.truncated,
    startOffset: result.startOffset,
    hasOlder: result.hasOlder,
    ...(result.mediaUnsupported && { mediaUnsupported: true as const }),
  };
}

export function toReadBeforeResponse(result: ReadSessionBeforeResult): ReadSessionBeforeResult {
  return {
    entries: result.entries, prevOffset: result.prevOffset, hasOlder: result.hasOlder,
    ...(result.mediaUnsupported && { mediaUnsupported: true as const }),
  };
}

/** A notice delivered from another conversation is recorded as the user's message; the screen shows it as a message from another session. */
export function withNotices<T extends { entries: TranscriptEntry[] }>(result: T, isNotice: (commandId: string) => boolean): T {
  let changed = false;
  const entries = result.entries.map((entry) => {
    // Only a user entry with an id can be a notice; other kinds are never looked up.
    if (entry.type !== 'user' || typeof entry.uuid !== 'string' || entry.uuid === '') return entry;
    if (!isNotice(entry.uuid)) return entry;
    changed = true;
    return { ...entry, type: 'system' as const, systemKind: 'peer_message' as const };
  });
  return changed ? { ...result, entries } : result;
}
