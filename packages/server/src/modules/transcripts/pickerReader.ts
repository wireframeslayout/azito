import { screenMatchText, type InteractionContent, type InteractionQuestion } from '../notifications/interactionContent';
import { linesAboveKeyHint } from './questionScreen';
import { displayWidth, joinDrawnLines, mayHaveWrapped } from './screenWrap';

/**
 * Reads the AskUserQuestion picker a Claude Code pane shows now, as a structure (the question text and the numbered options), and says
 * whether it is the question the hub holds. The shape is the one in the fixtures `claude-2.1.263/blocked-ask-*`:
 *
 *     ──────────────            top rule (as wide as the pane)
 *      ☐ 好きな季節              header (a check box mark and the header text)
 *                               blank
 *     あなたの好きな季節はどれですか？   the question, wrapped over as many lines as it needs
 *                               blank
 *     ❯ 1. 春                   option rows: the cursor mark or two spaces, the number, the label (2 columns of indent)
 *          桜や新緑の季節          its description (5 columns of indent), wrapped the same way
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
/** An option row: `❯ 1. label` for the one under the cursor, two spaces for the rest. Anything deeper is the row's description. */
const OPTION_ROW_RE = /^(?:❯ | {2})(\d{1,2})\.\s+(\S.*)$/;
/** A description line: indented deeper than a row (five columns in the fixtures, under the label). */
const DESCRIPTION_LINE_RE = /^ {3,}\S/;

/** What Claude Code adds after the options of every picker (read from the fixtures, Claude Code 2.1.263), in the order it draws them. */
const ADDED_ITEMS = ['Type something.', 'Chat about this'] as const;

export interface PickerOption {
  number: number;
  /** The label, drawn on the row's own line. A label that might have wrapped onto the next line cannot be told from a description (the indent is the same), so such a picker is not readable. */
  label: string;
  /** The description lines under the row joined as one text, or null when the row has none. */
  description: string | null;
}

export interface PickerReading {
  /** The question's lines joined (see `joinDrawnLines`). */
  question: string;
  /** The numbered options 1..n, without the items Claude Code adds after them. */
  options: PickerOption[];
}

interface PickerBody {
  lines: string[];
  /** The pane's width in columns: the top rule runs across all of it. */
  columns: number;
}

/**
 * The lines under the top rule that opens the current picker, without the header line and without the rule drawn above the last added item.
 * Null when no such rule is found, or when the range cannot be fixed: a second header mark, or a rule beyond the one the last added item has,
 * or an earlier rule with a header right under it (the question's own text could be drawn like a picker's top).
 */
function pickerBody(lines: string[]): PickerBody | null {
  const rules = lines.flatMap((line, index) => (RULE_LINE_RE.test(line) ? [index] : []));
  for (let r = rules.length - 1; r >= 0; r -= 1) {
    const below = lines.slice(rules[r] + 1);
    const firstFilled = below.findIndex((line) => line.trim() !== '');
    if (firstFilled < 0 || !HEADER_LINE_RE.test(below[firstFilled])) continue;
    const rest = below.slice(firstFilled + 1);
    if (rest.filter((line) => RULE_LINE_RE.test(line)).length > 1 || rest.some((line) => HEADER_LINE_RE.test(line))) return null;
    if (r > 0 && HEADER_LINE_RE.test(lines.slice(rules[r - 1] + 1).find((line) => line.trim() !== '') ?? '')) return null;
    const body = rest.filter((line) => !RULE_LINE_RE.test(line));
    while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
    return { lines: body, columns: displayWidth(lines[rules[r]].trim()) };
  }
  return null;
}

/** The options from the last `1.` row to the end, numbered 1, 2, 3... in order with nothing else between them; null when the rows do not form that. */
function readOptions(lines: string[], first: number, columns: number): PickerOption[] | null {
  const rows: Array<{ label: string; labelLine: string; descriptionLines: string[] }> = [];
  for (const line of lines.slice(first)) {
    const row = OPTION_ROW_RE.exec(line);
    const current = rows[rows.length - 1];
    if (row) {
      if (Number(row[1]) !== rows.length + 1) return null;
      rows.push({ label: row[2].trim(), labelLine: line, descriptionLines: [] });
    } else if (DESCRIPTION_LINE_RE.test(line) && current) {
      if (current.descriptionLines.length === 0 && mayHaveWrapped(current.labelLine, line, columns)) return null;
      current.descriptionLines.push(line);
    } else {
      return null;
    }
  }
  const options: PickerOption[] = [];
  for (const [index, row] of rows.entries()) {
    const description = row.descriptionLines.length === 0 ? null : joinDrawnLines(row.descriptionLines, columns);
    if (row.descriptionLines.length > 0 && description === null) return null;
    options.push({ number: index + 1, label: row.label, description });
  }
  return options;
}

/** The options without the items Claude Code adds after them (`Type something.`, then `Chat about this`). */
function withoutAddedItems(options: PickerOption[]): PickerOption[] {
  const isItem = (option: PickerOption | undefined, item: string): boolean => option !== undefined && option.description === null && screenMatchText(option.label) === screenMatchText(item);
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
  body.lines.forEach((line, index) => {
    const row = OPTION_ROW_RE.exec(line);
    if (row && Number(row[1]) === 1) firstOption = index;
  });
  if (firstOption < 0 || body.lines.slice(0, firstOption).some((line) => OPTION_ROW_RE.test(line))) return null;
  const questionLines = body.lines.slice(0, firstOption).filter((line) => line.trim() !== '');
  const question = joinDrawnLines(questionLines, body.columns);
  const options = readOptions(body.lines, firstOption, body.columns);
  if (questionLines.length === 0 || question === null || !options) return null;
  return { question, options: withoutAddedItems(options) };
}

/**
 * An option row shows the held option when its label equals the held label and its description equals the held description (compared as
 * `screenMatchText` makes them): an option the hub holds without a description has none on screen, and one with a description has the same one.
 */
function optionMatches(shown: PickerOption, held: InteractionQuestion['options'][number]): boolean {
  const heldDescription = held.description === undefined ? '' : screenMatchText(held.description);
  const shownDescription = shown.description === null ? '' : screenMatchText(shown.description);
  return screenMatchText(shown.label) === screenMatchText(held.label) && shownDescription === heldDescription;
}

/**
 * Whether `reading` is the picker of the first question of `content` (the one a picker opens on): the same number of options, each row the
 * held option with the same number (label and description equal), and the question text equal. The held question's `header` is not compared
 * (the screen may shorten it). Equal means equal as `screenMatchText` makes them: nothing is allowed to be cut short or to stand for more.
 */
export function pickerShowsQuestion(reading: PickerReading, content: InteractionContent): boolean {
  const [question] = content.questions;
  if (!question || reading.options.length !== question.options.length) return false;
  if (screenMatchText(reading.question) !== screenMatchText(question.question)) return false;
  return question.options.every((option, index) => optionMatches(reading.options[index], option));
}
