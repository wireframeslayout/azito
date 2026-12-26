import type { PendingQuestionItem } from '../../transcript/transcriptTypes';

export interface AskedQuestion extends PendingQuestionItem {
  /** By position of the option. */
  previews: (string | undefined)[];
}

interface RawOption { label: string; description?: string; preview?: string }
interface RawQuestion { question: string; header?: string; multiSelect?: boolean; options: RawOption[] }

/** The questions of a request's input, or null when it is not in that form. */
export function askedQuestions(input: Record<string, unknown> | null): AskedQuestion[] | null {
  const list = input?.questions;
  if (!Array.isArray(list) || list.length === 0) return null;
  const raw = list as Partial<RawQuestion>[];
  if (!raw.every((q) => typeof q.question === 'string' && Array.isArray(q.options))) return null;
  return (raw as RawQuestion[]).map((q) => ({
    question: q.question,
    header: q.header,
    multiSelect: q.multiSelect === true,
    options: q.options.map(({ label, description }) => ({ label, description })),
    previews: q.options.map((option) => option.preview),
  }));
}
