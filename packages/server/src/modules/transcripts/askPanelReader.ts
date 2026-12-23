import { squash, squashHeader, type AskStep } from '../notifications/askStep';
import type { PickerOption, PickerScreen, PickerShape } from '../notifications/pickerScreen';
import type { AskPanel } from './askPanel';
import { joinDrawnLines } from './screenWrap';

/** Reads the content of an Ask panel (`askPanel.ts`) under the same rule as `pickerReader.ts`: what does not have the drawn shape is not readable, never a guess. */

const OPTION_ROW_RE = /^(?: {2}❯ | {4})(\d{1,2})\. (\S.*)$/;
const CURSOR_ROW_RE = /^ {2}❯ (?=\d{1,2}\. )/;
const DESCRIPTION_LINE_RE = /^ {7,}\S/;
const CHECKED_BOX_RE = /^\[[✔✓xX]\] /;
const CHECK_BOX_RE = /^\[[ ✔✓xX]\] /;
/** The button under the rows of a multi-select question (`❯` when the cursor is on it). */
const BUTTON_ROW_RE = /^ {2}[ ❯] {4}(?:Submit|Next)$/;
const QUESTION_BAR_RE = /^ {2}│ ?/;
const ADDED_ITEM = 'Type something else';
/** Wrapped text ends two columns before the pane's edge. */
const RIGHT_MARGIN = 2;

interface Row extends PickerOption { hasCursor: boolean; hasCheckBox: boolean }

/** The rows numbered 1, 2, 3... with nothing else between them, or null. */
function readRows(lines: string[], columns: number): Row[] | null {
  const rows: Array<{ line: string; label: string; descriptionLines: string[] }> = [];
  for (const line of lines) {
    const match = OPTION_ROW_RE.exec(line);
    const current = rows[rows.length - 1];
    if (match) {
      if (Number(match[1]) !== rows.length + 1) return null;
      rows.push({ line, label: match[2], descriptionLines: [] });
    } else if (current && DESCRIPTION_LINE_RE.test(line)) current.descriptionLines.push(line);
    else return null;
  }
  return rows.map(({ line, label, descriptionLines }, index) => ({
    number: index + 1, label, description: descriptionLines.length === 0 ? null : joinDrawnLines(descriptionLines, columns),
    hasCursor: CURSOR_ROW_RE.test(line), hasCheckBox: CHECK_BOX_RE.test(label),
  }));
}

/** Only a plain question with the cursor on one of its own options is answered by a digit: on the added item a digit is typed into the free input. */
function shapeOf(panel: AskPanel, rows: Row[], hasAddedItem: boolean): PickerShape {
  if (panel.hasTabs) return 'multiple_questions';
  if (rows.some((row) => row.hasCheckBox)) return 'multi_select';
  const cursors = rows.filter((row) => row.hasCursor);
  if (!hasAddedItem || cursors.length !== 1) return 'unrecognized';
  if (cursors[0] === rows[rows.length - 1]) return 'cursor_on_added_item';
  return panel.hint.includes('enter to select') ? 'single_select' : 'unrecognized';
}

/** The text of the lines above the options: joined at their drawn width, then without the bars. */
function readQuestion(lines: string[], columns: number): string {
  return joinDrawnLines(lines.map((line) => line.replace(QUESTION_BAR_RE, '')), columns - (QUESTION_BAR_RE.test(lines[0]) ? 4 : 0));
}

const REVIEW_LABELS = ['Submit answers', 'Cancel'];

function stepOf(panel: AskPanel, question: string[], rows: Row[], hasAddedItem: boolean): AskStep {
  if (panel.hasTabs && rows.length === REVIEW_LABELS.length && rows.every((row, index) => row.label === REVIEW_LABELS[index])) {
    return { kind: 'review', header: squashHeader(panel.header), summary: squash(question.join('')) };
  }
  const added = hasAddedItem ? rows[rows.length - 1] : undefined;
  const cursor = rows.find((row) => row.hasCursor);
  const isOnButton = panel.lines[panel.lines.length - 1].startsWith('  ❯ ') && BUTTON_ROW_RE.test(panel.lines[panel.lines.length - 1]);
  return {
    kind: 'question',
    header: squashHeader(panel.header),
    text: squash(question.map((line) => line.replace(QUESTION_BAR_RE, '')).join('')),
    options: (hasAddedItem ? rows.slice(0, -1) : rows).map((row) => ({ text: squash(row.label.replace(CHECK_BOX_RE, '') + (row.description ?? '')), isChecked: CHECKED_BOX_RE.test(row.label) })),
    isMultiSelect: rows.some((row) => row.hasCheckBox),
    hasTabs: panel.hasTabs,
    cursor: rows.filter((row) => row.hasCursor).length + Number(isOnButton) !== 1 ? 'unknown' : isOnButton ? 'button' : cursor === added ? 'free_input' : 'option',
    isFreeInputEmpty: added !== undefined && !CHECKED_BOX_RE.test(added.label),
  };
}

export function readAskPanel(panel: AskPanel, hash: (lines: string[]) => string): PickerScreen | null {
  const first = panel.lines.findIndex((line) => OPTION_ROW_RE.exec(line)?.[1] === '1');
  if (first < 0) return null;
  const question = panel.lines.slice(0, first).filter((line) => line !== '');
  const width = panel.columns - RIGHT_MARGIN;
  const isButtonLast = BUTTON_ROW_RE.test(panel.lines[panel.lines.length - 1]);
  const rows = readRows(isButtonLast ? panel.lines.slice(first, -1) : panel.lines.slice(first), width);
  if (question.length === 0 || !rows) return null;
  const last = rows[rows.length - 1];
  // In a very narrow pane the item's own name wraps, and a wrapped name is drawn where a description is.
  const hasAddedItem = [last.label.replace(CHECK_BOX_RE, ''), last.description].filter(Boolean).join(' ') === ADDED_ITEM;
  const options = (hasAddedItem ? rows.slice(0, -1) : rows).map(({ number, label, description }) => ({ number, label, description }));
  if (options.length === 0) return null;
  return {
    header: panel.header, question: readQuestion(question, width), options, shape: shapeOf(panel, rows, hasAddedItem), step: stepOf(panel, question, rows, hasAddedItem),
    // Neither the cursor mark nor the key hint (which changes with the row under the cursor) says anything about the question.
    fingerprint: hash([panel.topRule, ...panel.headerLines, ...panel.lines.map((line) => line.replace(CURSOR_ROW_RE, '    '))]),
  };
}
