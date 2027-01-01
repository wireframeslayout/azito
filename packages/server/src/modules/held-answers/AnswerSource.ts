import type { z } from 'zod';
import type { choiceLabelKeySchema, titleKeySchema } from '@azito/contract';
import type { Principal } from '../../shared/auth/Principal';

export type SourceKind = 'action' | 'session_request' | 'wiki_proposal' | 'run_decision' | 'execution_approval' | 'run_step' | 'run_item' | 'automation_fire';

/** An answer that can be given from a list, as it is sent. */
export interface AnswerChoice {
  id: string;
  label: string;
  /** Set when `label` is a fixed name, which the screen words by this key. */
  labelKey?: z.infer<typeof choiceLabelKeySchema>;
  recommended: boolean;
  answer: Record<string, unknown>;
}

/** Something that waits for an answer, wherever it is kept. */
export interface SourceItem {
  source: SourceKind;
  itemId: string;
  threadId: number | null;
  projectId: number | null;
  title: string;
  /**
   * What is told beside the title, on the list of the operator's screen alone: it can hold a secret, so it goes where `title`
   * goes only there (never into a held answer, a notice or a log).
   */
  subject?: string;
  reason?: string;
  /** Set when `title` is only a name, which the screen words by this key. */
  titleKey?: z.infer<typeof titleKeySchema>;
  open: boolean;
  /** The number of this wait, which notices tell it by (`tasks/waitNumber.ts`); absent where none is recorded. */
  waitNo?: number;
  /** Text that changes when what is asked changes. */
  rev: string;
  irreversible: boolean;
  createdAt: string;
  kind: 'confirm' | 'todo';
  /** Answered only after its detail was opened; always true for what cannot be undone. */
  openFirst: boolean;
  /** The answers that can be chosen from a list, the recommended one first; none: it is opened to be answered. */
  choices: AnswerChoice[];
  /**
   * Whether a note can go with the answer. `with_choice`: as `{ ...choice.answer, comment }`; `alone`: also without a choice, as
   * `{ action: 'comment', comment }`. Only what `check` takes in these forms has a value.
   */
  commentable: 'with_choice' | 'alone' | null;
  /** The conversation that asked. */
  sessionId: number | null;
}

export interface AnswerSource<A> {
  /** What waits for an answer, oldest first. */
  list(): SourceItem[];
  /** Also returns a closed one; null when there is none. */
  read(itemId: string): SourceItem | null;
  /** Everything that is needed to answer it; null when there is none. */
  detail(itemId: string): Promise<unknown | null>;
  /** Whether the answer can be given. Writes nothing; `SourceRefusal` when it does not fit. */
  check(itemId: string, answer: A): void;
  /** Gives the answer, decided by `actor`. Called any number of times with the same `answerId`, it is taken once. A refusal is a `SourceRefusal`. */
  answer(itemId: string, input: { rev: string; answer: A; answerId: string; actor: Principal }): Promise<void>;
}

/** The source did not take an answer. The message never holds what was answered. */
export class SourceRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** The number an `itemId` is for a source kept in a table with numbered rows; null for anything else. */
export function itemNumber(itemId: string): number | null {
  return /^[1-9]\d*$/.test(itemId) ? Number(itemId) : null;
}
