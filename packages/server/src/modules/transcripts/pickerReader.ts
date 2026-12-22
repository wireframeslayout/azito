import { screenMatchText, type InteractionContent, type InteractionQuestion } from '../notifications/interactionContent';
import { linesAboveKeyHint } from './questionScreen';

/**
 * Reads the AskUserQuestion picker a Claude Code pane shows now, as a structure (the question text and the numbered options), and says
 * whether it is the question the hub holds. The shape is the one in the fixtures `claude-2.1.263/blocked-ask-*`:
 *
 *     ──────────────            top rule
 *      ☐ 好きな季節              header (a check box mark and the header text)
 *                               blank
 *     あなたの好きな季節はどれですか？   the question, wrapped over as many lines as it needs
 *                               blank
 *     ❯ 1. 春                   option rows: the cursor mark or two spaces, the number, the label
 *          桜や新緑の季節          its description (deeper indent), wrapped the same way
 *       2. 夏 ...
 *       4. Type something.      what Claude Code adds after the options (the number after the last option)
 *     ──────────────            a second rule
 *       5. Chat about this      the last added item
 *                               blank
 *     Enter to select · ↑/↓ to navigate · Esc to cancel       the key hint, always the last thing drawn
 *
 * Only the lines between the last top rule above the hint and the hint are read, so a picker left in the scrollback, what the user said and
 * the agent's earlier text are never material. Anything that does not have this shape is "not readable" (null), never a guess.
 */

const RULE_LINE_RE = /^\s*─{10,}\s*$/;
/** The header line under the top rule: a check box mark (open / answered / submitted), after the left arrow a multi-question picker draws. */
const HEADER_LINE_RE = /^\s*(?:←\s*)?[☐☒☑✔✓]/;
/** An option row: `❯ 1. label` for the one under the cursor, two spaces for the rest. Anything deeper is the previous row's continuation. */
const OPTION_ROW_RE = /^(?:❯ | {2})(\d{1,2})\.\s+(\S.*)$/;
const CONTINUATION_LINE_RE = /^ {3,}\S/;

/** What Claude Code adds after the options of every picker (read from the fixtures, Claude Code 2.1.263), in the order it draws them. */
const ADDED_ITEMS = ['Type something.', 'Chat about this'] as const;

/** A question must show this much of its text to be matched when the screen cuts it short with an ellipsis (see `questionTextMatches`). */
const ELIDED_MIN_CHARS = 40;
const ELIDED_MIN_SHARE = 0.8;
const ELLIPSIS_RE = /(?:…|\.\.\.)$/u;

export interface PickerOption {
  number: number;
  /** The row's label line and any lines that continue it (a wrapped label, the description), joined with a space. The label alone cannot be told from its wrap. */
  text: string;
}

export interface PickerReading {
  /** The question's lines joined with a space. */
  question: string;
  /** The numbered options 1..n, without the items Claude Code adds after them. */
  options: PickerOption[];
}

/** The lines under the top rule that opens the current picker, without the header line and without the rule drawn above the last added item; null when no such rule is found. */
function pickerBody(lines: string[]): string[] | null {
  const rules = lines.flatMap((line, index) => (RULE_LINE_RE.test(line) ? [index] : []));
  for (let r = rules.length - 1; r >= 0; r -= 1) {
    const below = lines.slice(rules[r] + 1);
    const firstFilled = below.findIndex((line) => line.trim() !== '');
    if (firstFilled < 0 || !HEADER_LINE_RE.test(below[firstFilled])) continue;
    const rest = below.slice(firstFilled + 1);
    const innerRules = rest.filter((line) => RULE_LINE_RE.test(line)).length;
    if (innerRules > 1) return null;
    const body = rest.filter((line) => !RULE_LINE_RE.test(line));
    while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
    return body;
  }
  return null;
}

/** The options from the last `1.` row to the end, numbered 1, 2, 3... in order with nothing else between them; null when the rows do not form that. */
function readOptions(lines: string[], first: number): PickerOption[] | null {
  const options: Array<{ number: number; parts: string[] }> = [];
  for (const line of lines.slice(first)) {
    const row = OPTION_ROW_RE.exec(line);
    if (row) {
      if (Number(row[1]) !== options.length + 1) return null;
      options.push({ number: options.length + 1, parts: [row[2].trim()] });
    } else if (CONTINUATION_LINE_RE.test(line) && options.length > 0) {
      options[options.length - 1].parts.push(line.trim());
    } else {
      return null;
    }
  }
  return options.map((option) => ({ number: option.number, text: option.parts.join(' ') }));
}

/** The options without the items Claude Code adds after them (`Type something.`, then `Chat about this`). */
function withoutAddedItems(options: PickerOption[]): PickerOption[] {
  const isItem = (option: PickerOption | undefined, item: string): boolean => option !== undefined && screenMatchText(option.text) === screenMatchText(item);
  const last = options.length - 1;
  if (isItem(options[last], ADDED_ITEMS[1]) && isItem(options[last - 1], ADDED_ITEMS[0])) return options.slice(0, last - 1);
  if (isItem(options[last], ADDED_ITEMS[0])) return options.slice(0, last);
  return options;
}

/** The picker `screen` (a `capture-pane` text the caller has judged to be a picker) shows as a structure, or null when its shape cannot be read with certainty. */
export function readQuestionPicker(screen: string): PickerReading | null {
  const above = linesAboveKeyHint(screen);
  const body = above && pickerBody(above);
  if (!body) return null;
  let firstOption = -1;
  body.forEach((line, index) => {
    const row = OPTION_ROW_RE.exec(line);
    if (row && Number(row[1]) === 1) firstOption = index;
  });
  if (firstOption < 0) return null;
  const question = body.slice(0, firstOption).map((line) => line.trim()).filter((line) => line !== '');
  const options = readOptions(body, firstOption);
  if (question.length === 0 || !options) return null;
  return { question: question.join(' '), options: withoutAddedItems(options) };
}

/**
 * Whether the question text on screen is the held one: equal once whitespace is removed. A screen that cuts the question short with an
 * ellipsis shows its beginning only, so the shown part must be the held text's start, and be a large part of it (80% or more, or at
 * least 40 characters), so that a short stub cannot stand for a different, longer question. Which cut Claude Code makes is not in any
 * fixture; this is the strictest reading that still tolerates one.
 */
function questionTextMatches(shown: string, held: string): boolean {
  if (shown === held) return true;
  if (!ELLIPSIS_RE.test(shown)) return false;
  const start = shown.replace(ELLIPSIS_RE, '');
  const length = [...start].length;
  return held.startsWith(start) && (length >= ELIDED_MIN_CHARS || length >= [...held].length * ELIDED_MIN_SHARE);
}

/** An option row shows the held option when its text is the label, or the label followed by the description (both compared without whitespace). */
function optionTextMatches(shown: string, option: InteractionQuestion['options'][number]): boolean {
  const label = screenMatchText(option.label);
  if (label === '') return false;
  return shown === label || (option.description !== undefined && shown === label + screenMatchText(option.description));
}

/**
 * Whether `reading` is the picker of the first question of `content` (the one a picker opens on): the same number of options, each row
 * the held option with the same number, and the question text equal. The held question's `header` is not compared (the screen may shorten it).
 */
export function pickerShowsQuestion(reading: PickerReading, content: InteractionContent): boolean {
  const [question] = content.questions;
  if (!question || reading.options.length !== question.options.length) return false;
  if (!questionTextMatches(screenMatchText(reading.question), screenMatchText(question.question))) return false;
  return question.options.every((option, index) => optionTextMatches(screenMatchText(reading.options[index].text), option));
}
