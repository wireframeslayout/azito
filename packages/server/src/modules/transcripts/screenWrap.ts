/**
 * Joining the lines of a text the terminal wrapped. A picker is drawn in the pane's width, so a long question or description arrives as several
 * lines; the hub holds it as one text. Two boundaries look alike on screen and read differently: a break between words (the held text has a
 * space there) and a cut inside a word or a run of CJK characters (it has nothing there). Only a line drawn up to the right edge can be the
 * second kind, and only when a wide character sits at the cut is it certain that nothing was dropped; any other full-width line is ambiguous.
 */

/** Whether a code point takes two terminal columns (CJK, Hangul, kana, full-width forms, emoji). */
function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

/** The terminal columns `text` takes. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += isWide(char.codePointAt(0) ?? 0) ? 2 : 1;
  return width;
}

function startsWithWide(text: string): boolean {
  const first = [...text][0];
  return first !== undefined && isWide(first.codePointAt(0) ?? 0);
}

function endsWithWide(text: string): boolean {
  const chars = [...text];
  const last = chars[chars.length - 1];
  return last !== undefined && isWide(last.codePointAt(0) ?? 0);
}

/**
 * Whether the line `before` (as drawn, indentation included) might have been wrapped before `after`: it runs to the right edge, or the first
 * word of `after` would not have fit after it.
 */
export function mayHaveWrapped(before: string, after: string, columns: number): boolean {
  const width = displayWidth(before);
  if (width >= columns - 1) return true;
  const firstWord = after.trim().split(/\s+/u)[0] ?? '';
  return width + 1 + displayWidth(firstWord) > columns;
}

/**
 * The drawn `lines` of one text as the text they were wrapped from: lines are joined with a space (a wrap between words, or a line break the
 * text itself had, are both whitespace in the held text), except where a line ends at the right edge: there the cut is inside a word, and is
 * joined with nothing when a wide character sits at the cut. Another line that ends at the edge is ambiguous, so the text is not readable (null).
 */
export function joinDrawnLines(lines: string[], columns: number): string | null {
  let text = '';
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (index > 0) {
      const before = lines[index - 1];
      if (displayWidth(before) >= columns - 1) {
        if (!endsWithWide(before.trim()) && !startsWithWide(line)) return null;
      } else {
        text += ' ';
      }
    }
    text += line;
  }
  return text;
}
