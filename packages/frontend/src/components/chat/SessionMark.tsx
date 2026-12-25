import { useTranslation } from 'react-i18next';
import type { ChatSession } from './sessionTypes';

type Mark = 'running' | 'waiting' | 'background' | 'needs_resolution' | 'error' | 'idle';

/** What a conversation needs from the person, or is doing. */
export function markOf(session: Pick<ChatSession, 'activity' | 'lastTurn' | 'problem'>): Mark {
  if (session.problem) return 'error';
  if (session.activity !== 'idle') return session.activity;
  return session.lastTurn === 'failed' ? 'error' : 'idle';
}

/** A small dot, told apart by shape of colour and named for a screen reader. */
export default function SessionMark({ session }: { session: ChatSession }) {
  const { t } = useTranslation('chat');
  const mark = markOf(session);
  if (mark === 'idle') return <span className="chat-mark is-idle" aria-hidden="true" />;
  return <span className={`chat-mark is-${mark}`} role="img" aria-label={t(`activity.${mark}`)} title={t(`activity.${mark}`)} />;
}
