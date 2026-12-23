import type { InteractionContent, InteractionQuestion } from './interactionContent';

/**
 * One screen of the "Ask" panel (Claude Code 2.1.355 and later, `transcripts/askPanel.ts`) as answering all of its questions needs it: which
 * question it shows, what is chosen there and where the cursor is. `pickerScreen.ts` holds what a single digit key needs. Every text is without
 * white space: how the pane wrapped it leaves no trace.
 */
export type AskStep =
  | {
    kind: 'question';
    /** The panel's header (every question's, with tabs), without the marks of the answered ones. */
    header: string;
    text: string;
    /** The options, without the item Claude Code adds: their name and description together. The answered option of a single-select question has a `✔` in it. */
    options: Array<{ text: string; isChecked: boolean }>;
    isMultiSelect: boolean;
    /** Whether the panel holds several questions (tabs and a review before anything is submitted). */
    hasTabs: boolean;
    /** `free_input`: a digit would be typed into it. `button`: `Submit` / `Next` under a multi-select question's rows, where digits do nothing. */
    cursor: 'option' | 'free_input' | 'button' | 'unknown';
    /** Whether the added free-input item is as Claude Code drew it: nothing typed, not checked. */
    isFreeInputEmpty: boolean;
  }
  /** The last tab: every answer listed, over `Submit answers` and `Cancel`. */
  | { kind: 'review'; header: string; summary: string };

const ANSWERED_MARK = '✔';

export const squash = (text: string): string => text.replace(/\s/gu, '');
/** A header as compared: Claude Code adds a mark to each answered question's. */
export const squashHeader = (text: string): string => squash(text).replaceAll(ANSWERED_MARK, '');

const headerOf = ({ questions }: InteractionContent): string => squashHeader(questions.map((question) => question.header ?? '').join('') + (questions.length > 1 ? 'Submit' : ''));

function isSameQuestion(step: Extract<AskStep, { kind: 'question' }>, question: InteractionQuestion): boolean {
  const isSameOption = (drawn: string, label: string, description: string): boolean => drawn === squash(label + description)
    || (!step.isMultiSelect && drawn === squash(label + ANSWERED_MARK + description));
  return step.isMultiSelect === question.multiSelect && step.text === squash(question.question) && step.options.length === question.options.length
    && question.options.every(({ label, description }, index) => isSameOption(step.options[index].text, label, description ?? ''));
}

/** The place of `step` among the questions the hook reported (their number for the review); null when it is none of them, or could be two. */
export function askStepIndex(step: AskStep, content: InteractionContent): number | null {
  if (step.header !== headerOf(content)) return null;
  if (step.kind === 'review') return content.questions.length;
  if (step.hasTabs !== content.questions.length > 1) return null;
  const matches = content.questions.flatMap((question, index) => (isSameQuestion(step, question) ? [index] : []));
  return matches.length === 1 ? matches[0] : null;
}

/** An option's name as the review lists it: among several, one that holds a comma or a quote is quoted, so the list reads only one way. */
const listedLabel = (label: string, isMultiSelect: boolean): string => squash(isMultiSelect && /[",]/.test(label) ? JSON.stringify(label) : label);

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
    const labels = answers[index].map((number) => listedLabel(question.options[number - 1].label, question.multiSelect));
    return [...new Set(starts.flatMap((start) => (summary.startsWith(name, start) ? listEnds(summary, start + name.length, labels) : [])))];
  }, [0]);
  return ends.includes(summary.length);
}
