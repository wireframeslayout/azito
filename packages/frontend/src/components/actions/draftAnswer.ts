// The answer that is being written for one item: a choice, a note, or both. No React.
//
// What holds for a note, wherever a draft is changed:
// - It is deleted only when (a) the user left its field empty, (b) the answer it went with was given (`sent`), or (c) the hub
//   said, when asked, that its item is closed. That an item left the list says nothing, of a draft with no note either.
// - It stays whatever becomes of the choice: taken away, gone from the item, put away, or changed in another tab.
// - Its `rev` is the one of the content it was begun on. It moves only when the user ties it to what is shown now, or chooses
//   on what is shown now. Another tab of the browser does neither for the field being written in here.

import { sameAnswer, type Answer, type Choice, type WaitingItem } from './actionTypes';
import type { Draft, Earlier } from './answerDrafts';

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
  return isBlankNote(draft) && !draft.erased && !draft.earlier;
}

/** The words set aside, which stay whatever becomes of the answer. */
const setAside = ({ earlier, earlierDropped }: Draft) => ({ ...(earlier && { earlier }), ...(earlierDropped && { earlierDropped }) });

/** What stays when the answer a draft was is done away with: its note, and the words set aside. */
export function noteLeft(draft: Draft): Draft | null {
  if (!hasComment(draft.comment) && !draft.earlier) return null;
  return { ...noteOnly(draft.rev, draft.comment ?? ''), ...setAside(draft) };
}

/**
 * What is left once the user has left the note's field. An empty one goes, except over an answer that came back, whose note
 * would show again.
 */
export function onceLeft(draft: Draft, hasReturned: boolean): Draft | null {
  if (!isBlankNote(draft) || draft.earlier) return draft;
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
    holdId: same ? draft.holdId : null, accepted: same ? draft.accepted : false, returned: false, ...(draft && setAside(draft)),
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
    return returnedId === undefined ? noteLeft(draft) : { ...noteOnly(draft.rev, draft.comment ?? ''), ...setAside(draft), erased: true };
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
    comment: draft?.comment, ...(on && { on }), ...(draft && setAside(draft)), ...unsent,
  };
}

/** How the answers of a kind stand by question. */
export interface AnswersByQuestion<A extends Answer = Answer> {
  /** The answers that say something: the part each stands at, and the words written in it. */
  entries: (answer: A) => { part: string; value: unknown; words?: string; inField?: boolean }[];
  /** The answer with each entry at the part `placed` gives it, for the questions `parts` names. */
  rebuild: (answer: A, placed: Map<string, unknown>, parts: Record<string, string>) => A;
}

/** As many sets of words as are kept of questions that are gone. */
export const EARLIER_MAX = 10;

function questionOf(content: string | undefined): string | undefined {
  const [first] = content === undefined ? [] : JSON.parse(content) as unknown[];
  return typeof first === 'string' ? first : undefined;
}

/** The words added as the newest, the same words once; the oldest go when there are too many. */
function keptWords(draft: Draft, words: Earlier[]): Pick<Draft, 'earlier' | 'earlierDropped'> {
  const all = words.reduce((kept, next) => [...kept.filter((before) => before.text !== next.text), next], draft.earlier ?? []);
  if (all.length === 0) return {};
  return { earlier: all.slice(-EARLIER_MAX), ...((draft.earlierDropped || all.length > EARLIER_MAX) && { earlierDropped: true as const }) };
}

/**
 * The draft as it stands for the questions asked now (`parts`): an answer goes with its question, also to another place, and
 * the words of one that is not asked any more are set aside. `before`: what was asked at the last read, for a draft that does
 * not say. The same draft where nothing is to be moved.
 */
export function realigned(
  draft: Draft, item: WaitingItem, parts: Record<string, string>, before: Record<string, string> | undefined,
  questions: AnswersByQuestion, used: (answer: Answer) => string[],
): Draft {
  if (!draft.answer || (!draft.on && draft.rev === item.rev)) return draft;
  const on = draft.on ?? before ?? {};
  // Words beside a decision stay in their field for as long as the decision is asked.
  const entries = questions.entries(draft.answer).filter((entry) => !(entry.inField && entry.part in parts));
  const placed = new Map<string, unknown>();
  const stays = entries.filter((entry) => on[entry.part] !== undefined && on[entry.part] === parts[entry.part]);
  for (const entry of stays) placed.set(entry.part, entry.value);
  const bound = Object.fromEntries(Object.entries(on).filter(([part, content]) => parts[part] === content));
  const gone: Earlier[] = [];
  for (const entry of entries.filter((candidate) => !stays.includes(candidate))) {
    const moved = Object.keys(parts).find((part) => !placed.has(part) && on[entry.part] !== undefined && parts[part] === on[entry.part]);
    if (moved !== undefined) {
      placed.set(moved, entry.value);
      bound[moved] = parts[moved];
    } else if (entry.words?.trim()) gone.push({ question: questionOf(on[entry.part]), text: entry.words });
  }
  if (stays.length === entries.length && draft.rev === item.rev) return draft;
  const answer = questions.rebuild(draft.answer, placed, parts);
  const rev = used(answer).every((part) => bound[part] === parts[part]) ? item.rev : '';
  const choice = rev ? item.choices.find((candidate) => sameAnswer(candidate.answer, answer)) : undefined;
  if (rev === draft.rev && gone.length === 0 && sameAnswer(answer, draft.answer)) return draft;
  return {
    ...draft, rev, answer, on: bound, choiceId: choice?.id ?? WRITTEN, label: choice?.label ?? '', labelKey: choice?.labelKey,
    ...keptWords(draft, gone), ...unsent,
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
