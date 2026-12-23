import type { InteractionContent, InteractionQuestion } from './interactionContent';

/**
 * One screen of the "Ask" panel (Claude Code 2.1.355 and later, `transcripts/askPanel.ts`) as answering all of its questions needs it: which
 * question it shows, what is chosen there and where the cursor is. `pickerScreen.ts` holds what a single digit key needs.
 */
export type AskStep =
  | {
    kind: 'question';
    /** The question's text without any white space: how the pane wrapped it leaves no trace. */
    text: string;
    /** The options, without the item Claude Code adds: their name and description together, without white space. */
    options: Array<{ text: string; isChecked: boolean }>;
    isMultiSelect: boolean;
    /** Whether the panel holds several questions (tabs and a review before anything is submitted). */
    hasTabs: boolean;
    /** `free_input`: a key would be typed into it. `button`: `Submit` / `Next` under a multi-select question's rows. */
    cursor: 'option' | 'free_input' | 'button' | 'unknown';
    /** Whether the added free-input item is as Claude Code drew it: nothing typed, not checked. */
    isFreeInputEmpty: boolean;
  }
  /** The last tab: every answer listed, over `Submit answers` and `Cancel`. `summary` is the list without white space. */
  | { kind: 'review'; summary: string };

/** Marks the panel puts on chosen rows are not part of the text, and neither is white space. */
export const squash = (text: string): string => text.replace(/[\s✔]/gu, '');

const isSameQuestion = (step: Extract<AskStep, { kind: 'question' }>, question: InteractionQuestion): boolean => step.isMultiSelect === question.multiSelect
  && step.text === squash(question.question)
  && step.options.length === question.options.length
  && question.options.every((option, index) => step.options[index].text === squash(option.label + (option.description ?? '')));

/** The place of `step` among the questions the hook reported (their number for the review); null when it is none of them, or could be two. */
export function askStepIndex(step: AskStep, content: InteractionContent): number | null {
  if (step.kind === 'review') return content.questions.length;
  if (step.hasTabs !== content.questions.length > 1) return null;
  const matches = content.questions.flatMap((question, index) => (isSameQuestion(step, question) ? [index] : []));
  return matches.length === 1 ? matches[0] : null;
}

/** The places in `text` where a list of exactly `labels`, in any order, can end when it starts at `from`. */
function listEnds(text: string, from: number, labels: string[]): number[] {
  return labels.flatMap((label, index) => {
    if (!text.startsWith(label, from)) return [];
    const end = from + label.length;
    if (labels.length === 1) return [end];
    return text[end] === ',' ? listEnds(text, end + 1, labels.filter((_, other) => other !== index)) : [];
  });
}

/**
 * Whether the review lists exactly `answers` (option numbers from 1, per question). The options of a multi-select question are listed in the order they
 * were checked, which is whatever it was in the terminal, so their order says nothing.
 */
export function isReviewOf(summary: string, content: InteractionContent, answers: number[][]): boolean {
  const ends = content.questions.reduce<number[]>((starts, question, index) => {
    const name = `${squash(question.header ?? '')}:`;
    const labels = answers[index].map((number) => squash(question.options[number - 1].label));
    return [...new Set(starts.flatMap((start) => (summary.startsWith(name, start) ? listEnds(summary, start + name.length, labels) : [])))];
  }, [0]);
  return ends.includes(summary.length);
}
