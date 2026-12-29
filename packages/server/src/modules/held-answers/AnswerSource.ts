export type SourceKind = 'action' | 'session_request';

/** Something that waits for an answer, wherever it is kept. */
export interface SourceItem {
  source: SourceKind;
  itemId: string;
  threadId: number | null;
  projectId: number | null;
  title: string;
  open: boolean;
  /** Text that changes when what is asked changes. */
  rev: string;
  irreversible: boolean;
  createdAt: string;
}

export interface AnswerSource<A> {
  /** What waits for an answer, oldest first. */
  list(): SourceItem[];
  /** Also returns a closed one; null when there is none. */
  read(itemId: string): SourceItem | null;
  /** Whether the answer can be given. Writes nothing; `SourceRefusal` when it does not fit. */
  check(itemId: string, answer: A): void;
  /** Gives the answer. Called any number of times with the same `answerId`, it is taken once. A refusal is a `SourceRefusal`. */
  answer(itemId: string, input: { rev: string; answer: A; answerId: string }): Promise<void>;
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
