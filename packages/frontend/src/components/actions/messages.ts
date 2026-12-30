// What is said of an answer, the same in a row and in the detail.

import type { TFunction } from 'i18next';
import type { RowNote } from './actionStore';
import type { Held } from './actionTypes';
import type { Draft } from './answerDrafts';

const REASON_CODES = new Set(['changed', 'already_answered', 'withdrawn', 'not_found', 'unreachable', 'failed', 'snapshot_mismatch', 'already_done']);

export function noteText(t: TFunction<'workspace'>, note: RowNote): string {
  return note.kind === 'refused' ? t('actions.note.refused', { reason: note.reason }) : t(`actions.note.${note.kind}`);
}

/** Why an answer came back. */
export function returnedText(t: TFunction<'workspace'>, { reasonCode, reason, answer }: Held): string {
  // A to-do is done, not answered.
  const code = reasonCode === 'already_answered' && answer?.action === 'done' ? 'already_done' : reasonCode;
  const said = code && REASON_CODES.has(code) ? t(`actions.reason.${code}`) : reason ?? t('actions.reason.failed');
  return t('actions.returned', { reason: said });
}

/** The keys of an answer that hold words a person wrote. */
const WRITTEN_KEYS = new Set(['comment', 'text', 'message', 'value']);

function wordsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(wordsOf);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, each]) => (WRITTEN_KEYS.has(key) && typeof each === 'string' ? [each] : wordsOf(each)));
}

/** All the words of a draft, to be copied once it can no longer be sent. */
export function writtenText(draft: Draft | undefined): string {
  if (!draft) return '';
  return [...(draft.earlier ?? []).map(({ text }) => text), draft.comment, ...wordsOf(draft.answer)].filter((words) => words !== undefined && words.trim() !== '').join('\n');
}
