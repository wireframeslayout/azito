import { callApiWithStatusAt } from '../../api/contractClient';

/**
 * One page of a conversation, by the path of where it is read from, written by the caller. The feed says which page it expects from
 * the query it asked with (the end, `offset`, `before`), which the path's type cannot: that is the one assertion here.
 */
type Page<T> = Promise<{ status: number; body: T }>;

/** The window's (or a headless conversation's) own transcript. */
export function readConversation<T>(path: `/transcripts/${string}/${string}`): Page<T> {
  return callApiWithStatusAt('GET /api/transcripts/:agent/:id', path) as unknown as Page<T>;
}

/** A subagent's transcript, within a window's conversation (`sessionId`). */
export function readSubagent<T>(path: `/transcripts/windows/${number}/subagents/${string}/entries?${string}`): Page<T> {
  return callApiWithStatusAt('GET /api/transcripts/windows/:windowId/subagents/:agentId/entries', path) as unknown as Page<T>;
}

/** A subagent's transcript, within a headless conversation. */
export function readSessionSubagent<T>(path: `/sessions/${number}/subagents/${string}/entries?${string}`): Page<T> {
  return callApiWithStatusAt('GET /api/sessions/:id/subagents/:agentId/entries', path) as unknown as Page<T>;
}
