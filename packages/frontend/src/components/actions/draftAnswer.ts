// The answer that is being written for one item: a choice, a note, or both. No React.

import { sameAnswer, type Choice, type WaitingItem } from './actionTypes';
import type { Draft } from './answerDrafts';

/** As many characters as the hub takes. */
export const COMMENT_MAX = 10_000;

type Answer = Record<string, unknown>;

export function hasComment(comment: string | undefined): boolean {
  return comment !== undefined && comment.trim() !== '';
}

/** The answer as it is sent: the choice's, with the note; the note alone where nothing is chosen. */
export function sentAnswer({ answer, comment }: Pick<Draft, 'answer' | 'comment'>): Answer {
  if (answer === null) return { action: 'comment', comment };
  return hasComment(comment) ? { ...answer, comment } : answer;
}

/** A sent answer taken apart. `choice` null: only a note was sent. */
export function splitAnswer(sent: Answer): { choice: Answer | null; comment: string | undefined } {
  const { comment, ...rest } = sent;
  return { choice: rest.action === 'comment' ? null : rest, comment: typeof comment === 'string' ? comment : undefined };
}

const unsent = { holdId: null, accepted: false, returned: false };
const noChoice = { choiceId: null, answer: null, label: '' };

/** The draft of an answer the hub gave back. Null when what it chose is not among the item's choices. */
export function draftOfAnswer(item: WaitingItem, rev: string, sent: Answer): Draft | null {
  const { choice, comment } = splitAnswer(sent);
  if (choice === null) return { rev, ...noChoice, comment, ...unsent };
  const found = item.choices.find((candidate) => sameAnswer(candidate.answer, choice));
  return found ? { rev, choiceId: found.id, answer: found.answer, label: found.label, comment, ...unsent } : null;
}

/** A note written and erased: kept where nothing kept would bring back the note of an answer that came back. */
export function blankNote(rev: string): Draft {
  return { rev, ...noChoice, comment: '', ...unsent };
}

/**
 * The draft after `choice` was chosen (null: the choice was taken away) on the item as it is shown. A note stays; null when
 * nothing is left.
 */
export function withChoice(draft: Draft | undefined, item: WaitingItem, choice: Choice | null, returnedId: string | undefined): Draft | null {
  const comment = draft?.comment;
  if (!choice) return comment ? { rev: item.rev, ...noChoice, comment, ...unsent } : null;
  // The ID belongs to one answer to one state of the item.
  const same = draft && draft.rev === item.rev && sameAnswer(draft.answer, choice.answer) && draft.holdId !== returnedId;
  return {
    rev: item.rev, choiceId: choice.id, answer: choice.answer, label: choice.label, comment,
    holdId: same ? draft.holdId : null, accepted: same ? draft.accepted : false, returned: false,
  };
}

/**
 * The draft after its note was written. It stays on the state of the item it was begun on: typing is no new look at what is
 * asked. Null when nothing is left.
 */
export function withComment(draft: Draft | undefined, item: WaitingItem, text: string): Draft | null {
  const comment = text === '' ? undefined : text;
  if (!draft) return comment ? { rev: item.rev, ...noChoice, comment, ...unsent } : null;
  if (!comment && draft.choiceId === null) return null;
  return { ...draft, comment, ...unsent };
}
