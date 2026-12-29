import type { TFunction } from 'i18next';
import { readableReason } from '../../lib/failureReason';
import { sessionErrorText, type SessionRefusal } from '../chat/sessionErrors';

/** The refusals of the threads API that have their own wording (`code` in the error body). */
const THREAD_CODES: ReadonlySet<string> = new Set([
  'conversations_left', 'conversations_require_operator', 'parent_archived', 'parent_not_found', 'project_not_found', 'project_required',
  'session_not_in_thread', 'thread_not_found',
]);

/** What to tell the person about a refusal: the thread's wording, the conversation's, or else the hub's own sentence. */
export function threadErrorText(t: TFunction<['workspace', 'chat']>, refusal: SessionRefusal): string {
  if (refusal.code && THREAD_CODES.has(refusal.code)) return t(`thread.errors.${refusal.code}`, { error: refusal.error });
  if (refusal.error === 'mux_driver_unavailable') return readableReason(refusal.error);
  return sessionErrorText(t as unknown as TFunction<'chat'>, refusal);
}
