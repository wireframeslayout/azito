// The answer that is being written for one item: a choice, a note, or both. No React.
//
// What holds for a note, wherever a draft is changed:
// - It is deleted only when (a) the user left its field empty, (b) the answer it went with was given (`sent`), or (c) the hub
//   said, when asked, that its item is closed. That an item left the list says nothing, of a draft with no note either.
// - It stays whatever becomes of the choice: taken away, gone from the item, put away, or changed in another tab.
// - Its `rev` is the one of the content it was begun on. It moves only when the user ties it to what is shown now, or chooses
//   on what is shown now. Another tab of the browser does neither for the field being written in here.

import { sameAnswer, type Answer, type Choice, type WaitingItem } from './actionTypes';
import type { Draft } from './answerDrafts';

/** As many characters as the hub takes. */
export const COMMENT_MAX = 10_000;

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

const noteOnly = (rev: string, comment: string | undefined): Draft => ({ rev, ...noChoice, comment, ...unsent });

/**
 * The draft of an answer the hub gave back. Where what it chose is not among the item's choices any more, its note alone; null
 * where there is none.
 */
export function draftOfAnswer(item: WaitingItem, rev: string, sent: Answer): Draft | null {
  // Where there is no note beside an answer, a `comment` in it is the answer's own.
  const { choice, comment } = item.commentable === null ? { choice: sent, comment: undefined } : splitAnswer(sent);
  const found = choice && item.choices.find((candidate) => sameAnswer(candidate.answer, choice));
  if (found) return { rev, choiceId: found.id, answer: found.answer, label: found.label, labelKey: found.labelKey, comment, ...unsent };
  // Where the answer is not one of a list's choices by nature, what was written is the answer: it is kept as it was sent.
  if (choice && item.commentable === null) return { rev, choiceId: WRITTEN, answer: choice, label: '', ...unsent };
  return choice === null || hasComment(comment) ? noteOnly(rev, comment) : null;
}

/** A draft that says nothing: no choice and no words. */
export function isBlankNote(draft: Draft): boolean {
  return draft.choiceId === null && !hasComment(draft.comment);
}

/** A draft a page that opens has no use for. An erased note is one: without it, the note that came back would show again. */
export function saysNothing(draft: Draft): boolean {
  return isBlankNote(draft) && !draft.erased;
}

/** What stays when the answer a draft was is done away with: its note. */
export function noteLeft(draft: Draft): Draft | null {
  return hasComment(draft.comment) ? noteOnly(draft.rev, draft.comment) : null;
}

/**
 * What is left once the user has left the note's field. An empty one goes, except over an answer that came back, whose note
 * would show again.
 */
export function onceLeft(draft: Draft, hasReturned: boolean): Draft | null {
  if (!isBlankNote(draft)) return draft;
  return hasReturned ? { ...draft, erased: true } : null;
}

/**
 * The draft after `choice` was chosen (null: the choice was taken away) on the item as it is shown. A note stays; null when
 * nothing is left.
 */
export function withChoice(draft: Draft | undefined, item: WaitingItem, choice: Choice | null, returnedId: string | undefined): Draft | null {
  if (!choice) {
    if (!draft) return null;
    // Over an answer that came back, an erased note is kept too.
    if (returnedId === undefined || draft.comment === undefined) return noteLeft(draft);
    return onceLeft(noteOnly(draft.rev, draft.comment), true);
  }
  // The ID belongs to one answer to one state of the item.
  const same = draft && draft.rev === item.rev && sameAnswer(draft.answer, choice.answer) && draft.holdId !== returnedId;
  return {
    rev: item.rev, choiceId: choice.id, answer: choice.answer, label: choice.label, labelKey: choice.labelKey, comment: draft?.comment,
    holdId: same ? draft.holdId : null, accepted: same ? draft.accepted : false, returned: false,
  };
}

/**
 * What the next words of a note are written on. `here` is the draft this tab shows, `saved` the one kept now, maybe by another
 * tab. Where the other one stands on other content, this tab's is written on: its note does not move to content that was not
 * confirmed here.
 */
export function writtenHere(here: Draft | undefined, saved: Draft | undefined): Draft | undefined {
  if (!here) return saved;
  // Gone meanwhile (sent, or left empty elsewhere): the words go on, on the content they were begun on.
  if (!saved) return noteOnly(here.rev, here.comment);
  return saved.rev === here.rev ? saved : here;
}

/**
 * The draft after its note was written; typing is no new look at what is asked. An emptied one stays until the field is left.
 * Null when there is none and nothing was written.
 */
export function withComment(draft: Draft | undefined, item: WaitingItem, text: string): Draft | null {
  if (!draft) return text === '' ? null : noteOnly(item.rev, text);
  return { ...draft, comment: text, erased: undefined, ...unsent };
}

/** Ticked beside what was read: it holds for that content only. */
const CONFIRMATIONS = ['acknowledgeSecrets', 'confirmUnseen'];

/** The `choiceId` of an answer that was written in the detail and is none of the list's choices (their IDs are not empty). */
export const WRITTEN = '';

/** What a write in the detail says of an answer of several parts. */
export interface Binding {
  /** What each part of the answer is asked now. */
  parts: Record<string, string>;
  /** The parts the answer as written holds something for. */
  used: string[];
  /** The parts this write chose or wrote: they are bound to what is asked now, and no other. */
  chose: string[];
}

/** Whether the part of a draft was chosen on what `parts` asks now. A draft made by a list's choice stands on its `rev`. */
export function holdsPart(draft: Draft | undefined, rev: string, parts: Record<string, string>, part: string): boolean {
  if (!draft) return false;
  return draft.on ? draft.on[part] === parts[part] : draft.rev === rev;
}

/**
 * The draft after `answer` was written in the detail, on the item as it is shown there (null: taken away). One that is a choice
 * of the list is that choice. A note stays; null when nothing is left.
 */
export function withAnswer(
  draft: Draft | undefined, item: WaitingItem, answer: Answer | null, returnedId: string | undefined, binding?: Binding,
): Draft | null {
  if (!answer) {
    if (!draft) return null;
    // Over an answer that came back, an empty draft is kept, or what came back would show again.
    return returnedId === undefined ? noteLeft(draft) : { ...noteOnly(draft.rev, draft.comment ?? ''), erased: true };
  }
  // As it is read back from the browser: a key with no value is not kept there, and would read as another answer.
  const kept = Object.fromEntries(Object.entries(answer).filter(([, value]) => value !== undefined));
  let rev = item.rev;
  let on: Draft['on'];
  if (binding) {
    on = { ...(draft?.on ?? (draft?.rev === item.rev ? binding.parts : {})) };
    for (const part of binding.chose) on[part] = binding.parts[part];
    // While a part stands on what was asked before, the whole is not for what is asked now.
    if (!binding.used.every((part) => on![part] === binding.parts[part])) rev = '';
  }
  const choice = rev ? item.choices.find((candidate) => sameAnswer(candidate.answer, kept)) : undefined;
  return {
    rev, choiceId: choice?.id ?? WRITTEN, answer: kept, label: choice?.label ?? '', labelKey: choice?.labelKey,
    comment: draft?.comment, ...(on && { on }), ...unsent,
  };
}

/** Takes the ticked boxes off. What the draft was sent with stays, so that an answer on its way can still be taken back. */
export function withoutConfirmations(draft: Draft): Draft {
  if (!draft.answer || !CONFIRMATIONS.some((key) => key in draft.answer!)) return draft;
  const answer = Object.fromEntries(Object.entries(draft.answer).filter(([key]) => !CONFIRMATIONS.includes(key)));
  return { ...draft, answer, choiceId: WRITTEN, label: '', labelKey: undefined };
}

/**
 * The draft once what was read cannot be taken for what it was written on. The boxes come off; with `changed` the whole answer
 * stays and is not sent until it is chosen again.
 */
export function outdatedDraft(draft: Draft, changed: boolean): Draft {
  const bare = withoutConfirmations(draft);
  if (changed) return { ...bare, rev: '', ...unsent };
  return bare === draft ? draft : { ...bare, ...unsent };
}

/** The note tied to what the item says now. */
export function reboundTo(draft: Draft, rev: string): Draft {
  return { ...draft, rev, ...unsent };
}

/** Whether two drafts would send the same, on the same content. */
export function sameContent(a: Draft, b: Draft): boolean {
  return a.rev === b.rev && a.choiceId === b.choiceId && (a.comment ?? '') === (b.comment ?? '') && sameAnswer(a.answer, b.answer);
}
