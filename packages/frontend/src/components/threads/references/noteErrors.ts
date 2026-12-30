import type { TFunction } from 'i18next';
import { refusalOf } from '../../chat/sessionErrors';

/** Why the note was not read or written. The hub's own sentence is never shown (see `referenceErrors.ts`). */
export type NoteErrorCode = 'invalid_note' | 'thread_archived' | 'thread_not_found' | 'network' | 'unknown';

export function noteErrorCodeOf(status: number, body: unknown): NoteErrorCode {
  const code = refusalOf(body)?.code;
  if (code === 'thread_archived' || code === 'thread_not_found') return code;
  // A body the contract refuses is answered in another shape than the hub's own `invalid_note`.
  return status === 400 ? 'invalid_note' : 'unknown';
}

export const noteErrorText = (t: TFunction<'workspace'>, code: NoteErrorCode): string => t(`threadReferences.note.errors.${code}`);
