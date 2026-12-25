// The instance the app sets up (i18n/index), taken without its setup: the API client, which imports this, is used where there is no page.
import i18n from 'i18next';

export const CONVERSATION_HELD_EVENT = 'azito:conversation-held';

export interface HeldConversation {
  sessionId: number;
  holder: 'chat' | 'cli';
}

/**
 * A refusal because a chat or its CLI window holds the conversation (restore, respawn, launch, a new window): whatever screen
 * asked, its sentence is put in the person's language, and the app is told who holds it, so that it can offer to open that.
 */
export function wordConversationHeld<T>(body: T): T {
  const refusal = body as { code?: unknown; sessionId?: unknown; holder?: unknown } | null;
  if (refusal?.code !== 'conversation_held' || typeof refusal.sessionId !== 'number') return body;
  if (refusal.holder !== 'chat' && refusal.holder !== 'cli') return body;
  window.dispatchEvent(new CustomEvent<HeldConversation>(CONVERSATION_HELD_EVENT, { detail: { sessionId: refusal.sessionId, holder: refusal.holder } }));
  return { ...body, error: i18n.t(`chat:errors.conversation_held_${refusal.holder}`) };
}
