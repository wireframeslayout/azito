import { z } from 'zod';

/**
 * The AskUserQuestion `tool_input` the question hook (PreToolUse) forwards to the hub
 * (`harness/hooks/azito-question.sh` / `azito-hook.mjs`), validated once at the webhook
 * boundary. Everything downstream (InteractionMonitor, the transcript read route, the chat UI)
 * receives these types and trusts them.
 */

/** Claude Code's AskUserQuestion asks 1 to 4 questions per call. */
export const ASK_USER_QUESTION_MAX_QUESTIONS = 4;
/** The tool documents 2 to 4 options per question; the limit leaves room for versions that allow more. */
export const MAX_OPTIONS_PER_QUESTION = 24;
export const MAX_QUESTION_TEXT_CHARS = 4000;
export const MAX_HEADER_CHARS = 200;
export const MAX_OPTION_LABEL_CHARS = 500;
export const MAX_OPTION_DESCRIPTION_CHARS = 4000;
export const MAX_TOOL_NAME_CHARS = 100;

/** Claude Code's `tool_use` ID (`toolu_...`), kept loose: only its being the same string everywhere matters. */
export const toolUseIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/);

/** The only tool whose picker the chat knows how to describe. */
export const ASK_USER_QUESTION_TOOL_NAME = 'AskUserQuestion';
/** The picker confirms an option on a digit key: 1 to 9 map to the first nine options. */
export const MAX_DIGIT_KEY_OPTIONS = 9;

/**
 * Why a question reached the hub without its content (the chat then shows the banner, with this reason).
 * - `too_large`: over the hook's payload limit, or over a hub limit above
 * - `invalid_shape`: the tool input is not the AskUserQuestion shape
 * - `no_node`: the hook host has no `node`, which the POSIX hook needs to build the JSON safely
 */
export const interactionContentIssueSchema = z.enum(['too_large', 'invalid_shape', 'no_node']);
export type InteractionContentIssue = z.infer<typeof interactionContentIssueSchema>;

const optionSchema = z.object({
  label: z.string().min(1).max(MAX_OPTION_LABEL_CHARS),
  description: z.string().max(MAX_OPTION_DESCRIPTION_CHARS).optional(),
  // The preview text itself is not carried; a previewed question's picker reads digits differently (see contentBlocker).
  hasPreview: z.boolean().optional(),
});

const questionSchema = z.object({
  question: z.string().min(1).max(MAX_QUESTION_TEXT_CHARS),
  header: z.string().max(MAX_HEADER_CHARS).optional(),
  // The CLI omits multiSelect for a single-select question, so absent means single select.
  multiSelect: z.boolean().optional().transform((value) => value === true),
  options: z.array(optionSchema).min(1).max(MAX_OPTIONS_PER_QUESTION),
});

export const interactionContentSchema = z.object({
  toolName: z.string().min(1).max(MAX_TOOL_NAME_CHARS),
  questions: z.array(questionSchema).min(1).max(ASK_USER_QUESTION_MAX_QUESTIONS),
});

export type InteractionContent = z.output<typeof interactionContentSchema>;
export type InteractionQuestion = InteractionContent['questions'][number];
export type InteractionQuestionOption = InteractionQuestion['options'][number];

export type InteractionContentResult =
  | { status: 'absent' }
  | { status: 'ok'; content: InteractionContent }
  | { status: 'dropped'; issue: InteractionContentIssue };

/**
 * Reads the `content` / `contentDropped` pair of an agent-interaction body. A signal whose content
 * cannot be used is still a valid "waiting for an answer" signal, so this never rejects the request;
 * it reports why the content is missing so the hub can log it and the chat can say so.
 */
export function parseInteractionContent(content: unknown, contentDropped: unknown): InteractionContentResult {
  if (content === undefined) {
    if (contentDropped === undefined) return { status: 'absent' };
    const reported = interactionContentIssueSchema.safeParse(contentDropped);
    return { status: 'dropped', issue: reported.success ? reported.data : 'invalid_shape' };
  }
  const parsed = interactionContentSchema.safeParse(content);
  if (parsed.success) return { status: 'ok', content: parsed.data };
  const tooLarge = parsed.error.issues.some((issue) => issue.code === 'too_big');
  return { status: 'dropped', issue: tooLarge ? 'too_large' : 'invalid_shape' };
}

/**
 * Why a question cannot be answered by one digit key from the chat (it is answered in the terminal instead). The first four are about the
 * question's kind, known from what the hook sent; `option_count` and `screen_unreadable` are about the picker on the screen (the chat answers
 * only what it has read from the screen: see `pickerScreen.ts`), and `pane_unknown` is a question whose pane could not be established.
 */
export const digitKeyBlockerSchema = z.enum(['not_ask_user_question', 'multiple_questions', 'multi_select', 'preview', 'option_count', 'pane_unknown', 'screen_unreadable', 'cursor_on_free_input']);
export type DigitKeyBlocker = z.infer<typeof digitKeyBlockerSchema>;

/**
 * Null when what the hook sent does not rule out one digit key: AskUserQuestion, a single question, single select, no preview. Otherwise the first
 * reason it does. A previewed question is drawn by the side-by-side picker, whose digit handler only moves the cursor while Enter confirms (read
 * from the Claude Code 2.1.332 bundle), so a digit alone would not answer it. Multiple questions and multi select take a sequence of keys:
 * see `isAnswerSet`.
 * This only vetoes: that the picker on the screen is answerable is decided from the screen.
 */
export function contentBlocker(content: InteractionContent): DigitKeyBlocker | null {
  if (content.toolName !== ASK_USER_QUESTION_TOOL_NAME) return 'not_ask_user_question';
  if (content.questions.length !== 1) return 'multiple_questions';
  const [question] = content.questions;
  if (question.multiSelect) return 'multi_select';
  if (question.options.some((option) => option.hasPreview === true)) return 'preview';
  return null;
}

/**
 * Whether the question is answered as a set (several questions, or several options of one) by a sequence of keys (`transcripts/answerSequence.ts`)
 * instead of one digit. Every option needs a digit key, options that differ only in white
 * space could not be told apart on the screen, and the review names each question by its header.
 */
export function isAnswerSet(content: InteractionContent): boolean {
  const { questions } = content;
  const areDistinct = (labels: string[]): boolean => new Set(labels.map((label) => label.replace(/\s/gu, ''))).size === labels.length;
  return content.toolName === ASK_USER_QUESTION_TOOL_NAME && (questions.length > 1 || questions[0].multiSelect)
    && questions.every(({ header, options }) => options.length <= MAX_DIGIT_KEY_OPTIONS && areDistinct(options.map((option) => option.label)) && !options.some((option) => option.hasPreview === true) && (questions.length === 1 || Boolean(header)));
}

/** A chat's answers to a set, as sent; `isCompleteAnswerSet` checks them against the questions. */
export const answerSetSchema = z.array(z.array(z.number().int().min(1).max(MAX_DIGIT_KEY_OPTIONS)).max(MAX_DIGIT_KEY_OPTIONS)).max(ASK_USER_QUESTION_MAX_QUESTIONS);

/** Whether `answers` (option numbers from 1, per question) answers every question of `content` with options it has. */
export function isCompleteAnswerSet(content: InteractionContent, answers: number[][]): boolean {
  return answers.length === content.questions.length && content.questions.every(({ multiSelect, options }, index) => {
    const chosen = answers[index];
    return chosen.length > 0 && (multiSelect || chosen.length === 1) && new Set(chosen).size === chosen.length
      && chosen.every((number) => Number.isInteger(number) && number >= 1 && number <= options.length);
  });
}

const rawOptionSchema = z.object({
  label: z.string(),
  description: z.string().nullish(),
  preview: z.unknown().optional(),
});
const rawQuestionSchema = z.object({
  question: z.string(),
  header: z.string().nullish(),
  multiSelect: z.boolean().nullish(),
  options: z.array(rawOptionSchema),
});

/**
 * The content of an AskUserQuestion `tool_use` input read from the agent's transcript (the raw tool input, not what the hook normalizes).
 * Same result as the hook's own normalization (`harness/hooks/azito-hook.mjs` `buildQuestionContent`), then the same validation as any
 * signal; null when it is not a usable AskUserQuestion input (a question the chat cannot show is left to the terminal).
 */
export function interactionContentFromToolInput(toolInput: unknown): InteractionContent | null {
  const raw = z.object({ questions: z.array(rawQuestionSchema).min(1) }).safeParse(toolInput);
  if (!raw.success) return null;
  const candidate = {
    toolName: ASK_USER_QUESTION_TOOL_NAME,
    questions: raw.data.questions.map((q) => ({
      question: q.question,
      ...(q.header == null ? {} : { header: q.header }),
      multiSelect: q.multiSelect === true,
      options: q.options.map((o) => ({
        label: o.label,
        ...(o.description == null ? {} : { description: o.description }),
        hasPreview: o.preview != null && o.preview !== '',
      })),
    })),
  };
  const parsed = interactionContentSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
