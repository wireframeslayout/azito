import type { FastifyReply } from 'fastify';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { TranscriptAgentBadResponseError, TranscriptAgentOutdatedError } from './sources/AgentTranscriptSource';
import type { ReadSessionBeforeResult, ReadSessionResult } from './sources/TranscriptSource';

/**
 * 会話ログの読み取り先（エージェントサーバー）に届かない／古いエージェントのときの応答。それ以外の例外は
 * そのまま投げる。503 / 501 の error 文字列は resolve-window の reason と同じで、フロントが区別して表示する。
 */
export function replyHostReadError(err: unknown, reply: FastifyReply): FastifyReply {
  if (err instanceof AgentUnreachableError) return reply.status(503).send({ error: 'agent_unreachable' });
  if (err instanceof TranscriptAgentOutdatedError) return reply.status(501).send({ error: 'agent_outdated' });
  if (err instanceof TranscriptAgentBadResponseError) return reply.status(502).send({ error: 'agent_bad_response' });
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
  };
}

export function toReadBeforeResponse(result: ReadSessionBeforeResult): ReadSessionBeforeResult {
  return { entries: result.entries, prevOffset: result.prevOffset, hasOlder: result.hasOlder };
}
