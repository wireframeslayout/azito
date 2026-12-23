/**
 * Where the AskUserQuestion picker is on the screen of Claude Code 2.1.355 and later, which draws it as an "Ask" panel (fixtures
 * `claude-2.1.356/blocked-ask-*`; the earlier picker is read by `pickerReader.ts` itself):
 *
 *     ──────────────              top rule, from the first column across the pane
 *       Ask · 好きな色              one question; several: `Ask  季節 ✔   飲み物   Submit`, over more lines in a narrow pane
 *                                 blank
 *       好きな色は？                the question; one that wraps carries a bar on every line (`  │ `)
 *       ❯ 1. 赤                   option rows: four columns of indent, the cursor mark in the third
 *            情熱的で力強い色       its description (seven columns or more)
 *         4. Type something else  the one item Claude Code adds
 *            Submit               `Submit` / `Next` under the rows of a multi-select question
 *                                 blank
 *       ↑/↓ to navigate · enter to select · esc to cancel      the key hint: what it lists depends on the row under the cursor and on the width
 *
 * Everything inside the panel is indented, so neither a rule nor a header drawn in the question's own text can be taken for the panel's.
 */

const TOP_RULE_RE = /^─{10,}$/;
const HEADER_RE = /^ {2}Ask(?: ·| {2}) *(\S.*)$/;
const HINT_ITEM = '(?:↑/↓ to navigate|←/→ to switch|enter to (?:select|submit|confirm)|space to toggle|ctrl\\+g to edit in [^·]+)';
const HINT_RE = new RegExp(`^(?:${HINT_ITEM} · )+esc to cancel$`, 'i');
/** A narrow pane can break the hint over more lines. */
const MAX_HINT_LINES = 4;

export interface AskPanel {
  /** The header's text after `Ask`. */
  header: string;
  /** Whether the header lists the tabs of several questions instead of naming one. */
  hasTabs: boolean;
  /** The pane's width in columns. */
  columns: number;
  topRule: string;
  headerLines: string[];
  /** The lines between the header and the key hint, without the blank ones around them. */
  lines: string[];
  /** The key hint as one line, lower-cased. */
  hint: string;
}

function trimBlank(lines: string[]): string[] {
  const filled = lines.flatMap((line, index) => (line === '' ? [] : [index]));
  return filled.length === 0 ? [] : lines.slice(filled[0], filled[filled.length - 1] + 1);
}

/** The key hint that ends `lines` (blank lines at the end already gone), as its text and the index of its first line. */
function endingHint(lines: string[]): { text: string; start: number } | null {
  // The longest run first: the last line of a broken hint reads as a whole one by itself.
  for (let count = Math.min(MAX_HINT_LINES, lines.length); count >= 1; count -= 1) {
    const text = lines.slice(-count).map((line) => line.trim()).join(' ');
    if (HINT_RE.test(text)) return { text: text.toLowerCase(), start: lines.length - count };
  }
  return null;
}

/** The Ask panel that ends `output` (a `capture-pane` text without colors), or null when it does not end with one. */
export function findAskPanel(output: string): AskPanel | null {
  const lines = trimBlank(output.split('\n').map((line) => line.replace(/\s+$/, '')));
  const hint = endingHint(lines);
  if (!hint) return null;
  const above = lines.slice(0, hint.start);
  const top = above.reduce((found, line, index) => (TOP_RULE_RE.test(line) ? index : found), -1);
  const headerLine = above[top + 1];
  const header = top < 0 || headerLine === undefined ? null : HEADER_RE.exec(headerLine);
  if (!header) return null;
  // The header runs to the blank line under it.
  const headerEnd = above.indexOf('', top + 1);
  if (headerEnd < 0) return null;
  const headerLines = above.slice(top + 1, headerEnd);
  return {
    header: [header[1], ...headerLines.slice(1).map((line) => line.trim())].join('   '), hasTabs: !headerLine.startsWith('  Ask ·'),
    columns: above[top].length, topRule: above[top], headerLines, lines: trimBlank(above.slice(headerEnd)), hint: hint.text,
  };
}
