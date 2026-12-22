/**
 * Joining the lines of a text the terminal wrapped, for display. A picker is drawn in the pane's width, so a long question or description arrives
 * as several lines. The original text's whitespace cannot be known from them (a break between words and a line break the text had look the same),
 * so the result is for the eye only: nothing is decided from it. What an answer acts on is the picker's fingerprint (`pickerReader.ts`).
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

function isWideChar(char: string | undefined): boolean {
  return char !== undefined && isWide(char.codePointAt(0) ?? 0);
}

/**
 * The drawn `lines` of one text as one text: lines are joined with a space, except where a line ends at the right edge and a wide character sits
 * at the cut (a run of CJK characters is cut wherever it reaches the edge, with nothing dropped there).
 */
export function joinDrawnLines(lines: string[], columns: number): string {
  let text = '';
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (index > 0) {
      const before = lines[index - 1];
      const cutInsideWideRun = displayWidth(before) >= columns - 1 && (isWideChar([...before.trim()].pop()) || isWideChar([...line][0]));
      if (!cutInsideWideRun) text += ' ';
    }
    text += line;
  }
  return text;
}
