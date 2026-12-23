import { createHash } from 'node:crypto';
import type { PickerOption, PickerScreen, PickerShape } from '../notifications/pickerScreen';
import { findAskPanel } from './askPanel';
import { readAskPanel } from './askPanelReader';
import { hasKeyHintLine, splitAtKeyHint, stripAnsi } from './questionScreen';
import { displayWidth, joinDrawnLines } from './screenWrap';

/**
 * Reads the AskUserQuestion picker a Claude Code pane shows now, as a structure (the header, the question text and the numbered options) and a
 * fingerprint of how it is drawn. Claude Code 2.1.355 and later draw another panel (`askPanel.ts`); servers still run earlier versions, whose
 * shape is the one in the fixtures `claude-2.1.263/blocked-ask-*`:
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
 *
 * The screen is the truth here: the numbers are the ones drawn, and a number sent for an option is the number of the row the user saw. How a
 * wrapped line is joined back into text only changes how the chat shows it. What makes an answer safe is the fingerprint (`pickerFingerprint`).
 */

const RULE_LINE_RE = /^\s*─{10,}\s*$/;
/** The header line under the top rule: a check box mark (open / answered / submitted), after the left arrow a multi-question picker draws. */
const HEADER_LINE_RE = /^\s*(?:←\s*)?[☐☒☑✔✓]/;
const HEADER_MARK_RE = /[☐☒☑✔✓]/gu;
/** An option row: `❯ 1. label` for the one under the cursor, two spaces for the rest. Anything deeper is the row's description. */
const OPTION_ROW_RE = /^(?:❯ | {2})(\d{1,2})\.\s+(\S.*)$/;
/** The cursor mark of an option row, which moves when the user presses an arrow key and so is not part of what the picker shows. */
const CURSOR_ROW_RE = /^❯ (\d{1,2}\.)/;
/** A description line: indented deeper than a row (five columns in the fixtures, under the label). */
const DESCRIPTION_LINE_RE = /^ {3,}\S/;
/** The key hint Claude Code 2.1.332 draws when the picker holds several questions (one question draws `↑/↓ to navigate`). */
const MULTI_QUESTION_HINT_RE = /tab\/arrow keys/i;
/** A label that starts with a check box: a multi-select picker's row. */
const CHECK_BOX_LABEL_RE = /^(?:\[[ xX✔✓]?\]|[☐☑☒])/u;

/** What Claude Code adds after the options of every picker (read from the fixtures, Claude Code 2.1.263), in the order it draws them. */
const ADDED_ITEMS = ['Type something.', 'Chat about this'] as const;

interface PickerBody {
  /** The header line as drawn. */
  headerLine: string;
  /** The lines under the header up to the key hint, without the rule drawn above the last added item. */
  lines: string[];
  /** The pane's width in columns: the top rule runs across all of it. */
  columns: number;
  /** The lines from the top rule to the end of the key hint, as drawn. */
  drawn: string[];
}

/**
 * Whether the rule at `earlier` has a header right under it and no whole key hint line between it and the rule at `start`: a picker's top, left
 * unfinished above the one read. A finished earlier picker (scrollback) has its own hint line; without one, the question's own text could be drawn
 * like a picker's top and the real start of the range cannot be told. The hint must be a line of its own (`hasKeyHintLine`): the words
 * `Esc to cancel` inside the question's text do not count.
 */
function opensWithoutClosing(above: string[], earlier: number, start: number): boolean {
  const between = above.slice(earlier + 1, start);
  const first = between.find((line) => line.trim() !== '');
  if (first === undefined || !HEADER_LINE_RE.test(first)) return false;
  return !hasKeyHintLine(between);
}

/**
 * The picker that opens at the last top rule above the key hint. Null when no such rule is found, or when the range cannot be fixed: a second
 * header mark, or a rule beyond the one the last added item has, or an earlier rule with a header right under it and no key hint line after it (the
 * question's own text could be drawn like a picker's top).
 */
function pickerBody(above: string[], hint: string[]): PickerBody | null {
  const rules = above.flatMap((line, index) => (RULE_LINE_RE.test(line) ? [index] : []));
  for (let r = rules.length - 1; r >= 0; r -= 1) {
    const below = above.slice(rules[r] + 1);
    const firstFilled = below.findIndex((line) => line.trim() !== '');
    if (firstFilled < 0 || !HEADER_LINE_RE.test(below[firstFilled])) continue;
    const rest = below.slice(firstFilled + 1);
    if (rest.filter((line) => RULE_LINE_RE.test(line)).length > 1 || rest.some((line) => HEADER_LINE_RE.test(line))) return null;
    if (rules.slice(0, r).some((earlier) => opensWithoutClosing(above, earlier, rules[r]))) return null;
    const lines = rest.filter((line) => !RULE_LINE_RE.test(line));
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
    return { headerLine: below[firstFilled], lines, columns: displayWidth(above[rules[r]].trim()), drawn: [...above.slice(rules[r]), ...hint] };
  }
  return null;
}

/**
 * What the picker looked like, as a hash of the lines drawn from its top rule to the end of its key hint, as they are (the width of the rule, the
 * text, the blank lines and the indents). Only the cursor mark is taken out: it moves with the arrow keys and says nothing about the question.
 * Anything else that changes (another question, another option text, another count, another width) is another fingerprint.
 */
function pickerFingerprint(drawn: string[]): string {
  return hashLines(drawn.map((line) => line.replace(CURSOR_ROW_RE, '  $1')));
}

const hashLines = (lines: string[]): string => createHash('sha256').update(lines.join('\n')).digest('hex');

/** The options from the first row to the end, numbered 1, 2, 3... in order with nothing else between them; null when the rows do not form that. */
function readOptions(lines: string[], columns: number): PickerOption[] | null {
  const rows: Array<{ label: string; descriptionLines: string[] }> = [];
  for (const line of lines) {
    const row = OPTION_ROW_RE.exec(line);
    const current = rows[rows.length - 1];
    if (row) {
      if (Number(row[1]) !== rows.length + 1) return null;
      rows.push({ label: row[2].trim(), descriptionLines: [] });
    } else if (DESCRIPTION_LINE_RE.test(line) && current) {
      current.descriptionLines.push(line);
    } else {
      return null;
    }
  }
  return rows.map((row, index) => ({ number: index + 1, label: row.label, description: row.descriptionLines.length === 0 ? null : joinDrawnLines(row.descriptionLines, columns) }));
}

/** The options without the items Claude Code adds after them, and whether both were there (the whole shape of the fixtures). */
function splitAddedItems(options: PickerOption[]): { selectable: PickerOption[]; hasBothItems: boolean } {
  const isItem = (option: PickerOption | undefined, item: string): boolean => option !== undefined && option.description === null && option.label === item;
  const last = options.length - 1;
  if (isItem(options[last], ADDED_ITEMS[1]) && isItem(options[last - 1], ADDED_ITEMS[0])) return { selectable: options.slice(0, last - 1), hasBothItems: true };
  if (isItem(options[last], ADDED_ITEMS[0])) return { selectable: options.slice(0, last), hasBothItems: false };
  return { selectable: options, hasBothItems: false };
}

interface ShapeInput {
  headerLine: string;
  /** The key hint lines as drawn. */
  hint: string[];
  selectable: PickerOption[];
  hasBothItems: boolean;
  /** The number of every row that carries the cursor mark. */
  cursorNumbers: number[];
}

/**
 * What kind of picker it is. Only the shape of the fixtures counts as `single_select`: a lone header, rows without check boxes, and both items
 * Claude Code adds, with the cursor mark on exactly one row and that row an option (on a free-input row a digit key is typed into the input, not taken as a
 * choice, so that is `cursor_on_added_item`; no mark or several marks is `unrecognized`: where a digit goes cannot be told). A header with arrows or several marks, or the key hint of several questions, is a multi-question picker (tabs and a Submit step). Anything else that parsed is
 * `unrecognized`: its digits are not known to answer it, so it is not answered from the chat.
 */
function pickerShape({ headerLine, hint, selectable, hasBothItems, cursorNumbers }: ShapeInput): PickerShape {
  const header = headerLine.trim();
  if (/[←→]/u.test(header) || (header.match(HEADER_MARK_RE)?.length ?? 0) > 1 || MULTI_QUESTION_HINT_RE.test(hint.join(' '))) return 'multiple_questions';
  if (selectable.some((option) => CHECK_BOX_LABEL_RE.test(option.label))) return 'multi_select';
  if (!/^☐\s+\S/u.test(header) || !hasBothItems) return 'unrecognized';
  // 答えられるのは、カーソルの印がちょうど 1 つあり、それが選択肢の行にあるときだけ（印が無い・複数ある画面では、数字がどこへ入るか分からない）。
  if (cursorNumbers.length !== 1) return 'unrecognized';
  return cursorNumbers[0] > selectable.length ? 'cursor_on_added_item' : 'single_select';
}

/** The numbers of the option rows that carry the cursor mark (one when the picker is drawn as expected). */
function cursorOptionNumbers(optionLines: string[]): number[] {
  return optionLines.flatMap((line) => {
    const mark = CURSOR_ROW_RE.exec(line)?.[1];
    return mark === undefined ? [] : [parseInt(mark, 10)];
  });
}

/** The index of the line holding option 1 (the question text is above it, and holds no option row), or -1. */
function firstOptionIndex(lines: string[]): number {
  const first = lines.findIndex((line) => OPTION_ROW_RE.exec(line)?.[1] === '1');
  return first < 0 || lines.slice(0, first).some((line) => OPTION_ROW_RE.test(line)) ? -1 : first;
}

/** The picker `screen` (a `capture-pane` text the caller has judged to be a picker) shows as a structure, or null when its shape cannot be read with certainty. */
export function readQuestionPicker(screen: string): PickerScreen | null {
  const panel = findAskPanel(stripAnsi(screen));
  if (panel) return readAskPanel(panel, hashLines);
  const split = splitAtKeyHint(screen);
  const body = split && pickerBody(split.above, split.hint);
  if (!split || !body) return null;
  const firstOption = firstOptionIndex(body.lines);
  if (firstOption < 0) return null;
  const questionLines = body.lines.slice(0, firstOption).filter((line) => line.trim() !== '');
  const optionLines = body.lines.slice(firstOption);
  const options = readOptions(optionLines, body.columns);
  if (questionLines.length === 0 || !options) return null;
  const { selectable, hasBothItems } = splitAddedItems(options);
  if (selectable.length === 0) return null;
  return {
    header: body.headerLine.trim().replace(/^[←\s]*[☐☒☑✔✓]\s*/u, ''),
    question: joinDrawnLines(questionLines, body.columns),
    options: selectable,
    shape: pickerShape({ headerLine: body.headerLine, hint: split.hint, selectable, hasBothItems, cursorNumbers: cursorOptionNumbers(optionLines) }),
    fingerprint: pickerFingerprint(body.drawn),
  };
}
