import type { ComponentType } from 'react';
import type { Answer, WaitingItem } from '../actionTypes';
import type { AnswersByQuestion } from '../draftAnswer';

export interface DetailProps<D, A extends Answer = Answer> {
  item: WaitingItem;
  detail: D;
  /** The answer as far as it is written. */
  draft: A | null;
  /** `chose`: the parts of an answer of several that this write chose or wrote; words added beside them choose none. */
  setDraft: (next: A | null, chose?: string[]) => void;
  /** Whether a part of the answer was chosen on what is asked now. One that was not is shown as not chosen. */
  holds: (part: string) => boolean;
  /** The `data-press` of a button of the answer: a press begun on other content is not taken. */
  press: (what: string) => string;
  disabled: boolean;
  /** The exact missing answer part currently computed by this kind. */
  missing: MissingKey | null;
  /** The draft was written on content that has changed since. */
  outdated: boolean;
  submit: () => void;
  retry: () => void;
}

export type MissingKey = 'choose' | 'answerAll' | 'comment' | 'confirmChecks' | 'evaluation' | 'reselect' | 'text';

export interface DetailKind<D, A extends Answer = Answer> {
  /** What is read to decide; it scrolls. */
  Content: ComponentType<DetailProps<D, A>>;
  /** The controls of the answer that stay in sight, below what scrolls. */
  Answer?: ComponentType<DetailProps<D, A>>;
  /** Null: the answer may be sent; else what it still needs. */
  missing: (detail: D, draft: A | null, item: WaitingItem) => MissingKey | null;
  /** The answer the send button itself gives, where there is nothing to choose; null where the answer is written first. */
  fixedAnswer?: (item: WaitingItem) => A | null;
  /** The content, field by field: a field that differs is a content that changed. */
  contentOf: (detail: D) => Record<string, string>;
  /** The answer as it is sent, without what only the writing of it needs. */
  finalize?: (draft: A, detail: D) => A;
  /** For an answer of several parts: what each is asked now. A part whose question changes is chosen again. */
  parts?: (detail: D, item: WaitingItem) => Record<string, string>;
  /** The parts the answer as written holds something for. */
  used?: (draft: A) => string[];
  /** For answers that are words to questions: they follow their question, or are set aside when it is gone. */
  questions?: AnswersByQuestion<A>;
  /** Set when this screen cannot answer the item at all. */
  unanswerable?: (item: WaitingItem, detail: D) => 'noAnswerScreen' | 'held' | null;
}

export type AnyDetailKind = DetailKind<unknown>;

/** The one place a kind forgets its own types: the table holds them by source, which is what says which they are. */
export function defineKind<D, A extends Answer>(kind: DetailKind<D, A>): AnyDetailKind {
  return kind as unknown as AnyDetailKind;
}

/** Text without the spaces around it; undefined where nothing is left. */
export const written = (text: string | undefined): string | undefined => text?.trim() || undefined;

/**
 * A content, as it is compared: the whole of it, so that no two read alike. For a question the first piece is its words, which
 * is what an answer kept for it is told by.
 */
export const contentKey = (...content: unknown[]): string => JSON.stringify(content);
