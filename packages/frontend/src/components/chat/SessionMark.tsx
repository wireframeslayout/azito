import type { ChatSession } from './sessionTypes';

export type Mark = 'running' | 'waiting' | 'background' | 'needs_resolution' | 'unreachable' | 'error' | 'idle';

/** What a conversation needs from the person, or is doing. */
export function markOf(session: Pick<ChatSession, 'activity' | 'lastTurn' | 'problem'>): Mark {
  if (session.problem) return 'error';
  if (session.activity !== 'idle') return session.activity;
  return session.lastTurn === 'failed' ? 'error' : 'idle';
}

/** A small dot, told apart by shape or colour. The list says the same in words, so it is not read out. */
export default function SessionMark({ session }: { session: ChatSession }) {
  return <span className={`chat-mark is-${markOf(session)}`} aria-hidden="true" />;
}
