// The instance the app sets up (i18n/index), taken without its setup: the API client, which imports this, is used where there is no page.
import i18n from 'i18next';

export const OWNED_BY_CHAT_EVENT = 'azito:owned-by-chat';

/**
 * A refusal because a chat holds the conversation (restore, respawn, launch): whatever screen asked, its sentence is put in the
 * person's language, and the app is told which chat, so that it can offer to open it.
 */
export function wordOwnedByChat<T>(body: T): T {
  const refusal = body as { code?: unknown; sessionId?: unknown } | null;
  if (refusal?.code !== 'conversation_owned_by_chat' || typeof refusal.sessionId !== 'number') return body;
  window.dispatchEvent(new CustomEvent<number>(OWNED_BY_CHAT_EVENT, { detail: refusal.sessionId }));
  return { ...body, error: i18n.t('chat:errors.conversation_owned_by_chat') };
}
