// The answers that were chosen and not sent yet, kept in the browser. No React.

import type { Choice } from './actionTypes';

/** Holds text of what is asked: it goes with the token (see the keys a change to a read-only token removes). */
export const DRAFTS_KEY = 'azito.actions.drafts';

export interface Earlier {
  /** The question they answered, where it is known. */
  question?: string;
  text: string;
}

export interface Draft {
  /** The `rev` of the item the choice was made on. */
  rev: string;
  /** Null, like `answer`, where only a note was written. */
  choiceId: string | null;
  /** The chosen choice's answer, without the note. */
  answer: Record<string, unknown> | null;
  /** The chosen choice's; empty without one. */
  label: string;
  /** Kept so that the choice is worded in the language of the screen that shows it. */
  labelKey?: Choice['labelKey'];
  comment?: string;
  /**
   * For an answer of several parts written in the detail: what each part that was chosen or written was asked when it was. A
   * part whose question reads otherwise now is chosen again; writing elsewhere does not bind it. Absent: all on `rev`.
   */
  on?: Record<string, string>;
  /** Words written for questions that are not asked any more, oldest first: not sent, and kept to be copied. */
  earlier?: Earlier[];
  /** There were more of them than are kept. */
  earlierDropped?: true;
  /** The note of an answer that came back was erased: it is not shown again. */
  erased?: true;
  /** The ID the answer is sent with, made before the first send; null until then. */
  holdId: string | null;
  /** The hub has taken it under `holdId`. */
  accepted: boolean;
  /** It came back under `holdId`: once the hub no longer has it, it was put away, and is not chosen again. */
  returned: boolean;
}

export type Drafts = Record<string, Draft>;

type DraftStorage = Pick<Storage, 'getItem' | 'setItem'>;

function isDraft(value: unknown): value is Draft {
  if (typeof value !== 'object' || value === null) return false;
  const draft = value as Record<string, unknown>;
  const chosen = typeof draft.choiceId === 'string' && typeof draft.answer === 'object' && draft.answer !== null;
  const noteOnly = draft.choiceId === null && draft.answer === null && typeof draft.comment === 'string';
  return typeof draft.rev === 'string' && typeof draft.label === 'string' && (chosen || noteOnly)
    && (draft.labelKey === undefined || typeof draft.labelKey === 'string')
    && (draft.on === undefined || (typeof draft.on === 'object' && draft.on !== null && Object.values(draft.on).every((part) => typeof part === 'string')))
    && (draft.earlier === undefined || (Array.isArray(draft.earlier) && draft.earlier.every((kept) => typeof (kept as Earlier | null)?.text === 'string')))
    && (draft.comment === undefined || typeof draft.comment === 'string') && (draft.erased === undefined || draft.erased === true)
    && (draft.holdId === null || typeof draft.holdId === 'string') && typeof draft.accepted === 'boolean' && typeof draft.returned === 'boolean';
}

/** What is saved. A value this cannot read counts as nothing saved; an entry it cannot read is left out. */
function parse(text: string | null): Drafts {
  if (text === null) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {};
  }
  const saved = value as { v?: unknown; items?: unknown } | null;
  if (saved?.v !== 1 || typeof saved.items !== 'object' || saved.items === null) return {};
  return Object.fromEntries(Object.entries(saved.items).filter((entry): entry is [string, Draft] => isDraft(entry[1])));
}

export function loadDrafts(storage: () => DraftStorage): Drafts {
  try {
    return parse(storage().getItem(DRAFTS_KEY));
  } catch {
    // The browser gives no storage: the first save says so.
    return {};
  }
}

/** What a page starts with: a draft that says nothing is thrown away, so that nothing new is written on its old `rev`. */
export function loadDraftsOnOpen(storage: () => DraftStorage, saysNothing: (draft: Draft) => boolean): Drafts {
  const drafts = loadDrafts(storage);
  for (const [key, draft] of Object.entries(drafts)) {
    if (!saysNothing(draft)) continue;
    saveDraft(storage, key, null);
    delete drafts[key];
  }
  return drafts;
}

/** As it would be read back, so that one made here and one read from the browser compare equal. */
const asSaved = (draft: Draft): string => JSON.stringify(Object.entries(draft).filter(([, value]) => value !== undefined).sort());

/**
 * What another tab saved, taken over what is here. A row that is `held` keeps what it has here, and one that says the same stays
 * the same object: what was chosen as recommended is told apart by it.
 */
export function mergeSaved(here: Drafts, saved: Drafts, held: (key: string) => boolean): Drafts {
  const merged = { ...saved };
  for (const [key, draft] of Object.entries(here)) {
    if (held(key) || (saved[key] && asSaved(saved[key]) === asSaved(draft))) merged[key] = draft;
  }
  return merged;
}

/**
 * Writes the change of one item over what is saved now, so that another tab of the browser keeps its own choices. False when the
 * browser does not take it.
 */
export function saveDraft(storage: () => DraftStorage, key: string, draft: Draft | null): boolean {
  try {
    const target = storage();
    const items = parse(target.getItem(DRAFTS_KEY));
    if (draft) items[key] = draft;
    else delete items[key];
    target.setItem(DRAFTS_KEY, JSON.stringify({ v: 1, items }));
    return true;
  } catch {
    return false;
  }
}
