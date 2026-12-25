// A long body costs more to turn into a string than to read: it is searched as bytes (UTF-8), and only what is used is
// decoded.

const NEWLINE = 10;

/** The start of the character that holds the byte at `at`. */
export function charStart(text: Buffer, at: number): number {
  let i = Math.min(Math.max(at, 0), text.length);
  while (i > 0 && i < text.length && (text[i] & 0xc0) === 0x80) i--;
  return i;
}

/** How many lines lie before the byte at `at` (lines are numbered from 0). */
export function lineAt(text: Buffer, at: number): number {
  let line = 0;
  for (let i = text.indexOf(NEWLINE); i >= 0 && i < at; i = text.indexOf(NEWLINE, i + 1)) line++;
  return line;
}

export function lineOf(text: Buffer, number: number): string {
  let from = 0;
  for (let i = 0; i < number; i++) {
    const end = text.indexOf(NEWLINE, from);
    if (end < 0) return '';
    from = end + 1;
  }
  const end = text.indexOf(NEWLINE, from);
  return text.toString('utf-8', from, end < 0 ? text.length : end);
}
