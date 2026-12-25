// The piece of a page shown with a search hit. The place is found in the normalized text and taken from the written one
// by its line number, which normalizing keeps (the length of a line it does not).
import { lineAt, lineOf } from './textBytes';
import { normalizeText } from './textNormalize';

const SNIPPET_LENGTH = 160;
const STEP = 500;

/** A very long line is looked through in overlapping parts, for the same reason. */
function partOfLine(line: string, terms: string[]): string {
  for (let from = 0; line.length > STEP * 2 && from < line.length; from += STEP) {
    const part = line.slice(from, from + STEP * 2);
    if (terms.some((term) => normalizeText(part).includes(term))) return part;
  }
  return line;
}

function firstLineWithText(written: Buffer): string {
  for (let n = 0; n < 20; n++) {
    const line = lineOf(written, n);
    if (line.trim() !== '') return line;
  }
  return '';
}

/** Around the first of the terms (given most telling first) that the body holds, else the start of the body. */
export function snippetOf(written: Buffer, normalized: Buffer, terms: string[]): string {
  let at = -1;
  for (const term of terms) {
    at = normalized.indexOf(term);
    if (at >= 0) break;
  }
  const part = partOfLine(at >= 0 ? lineOf(written, lineAt(normalized, at)) : firstLineWithText(written), terms);
  const chars = [...part];
  const found = normalizeText(part);
  const position = terms.map((term) => found.indexOf(term)).find((i) => i >= 0) ?? 0;
  // The position is that of the normalized text: the window starts well before it.
  const near = Math.floor((position / Math.max(1, found.length)) * chars.length);
  const start = Math.max(0, Math.min(near - SNIPPET_LENGTH / 4, chars.length - SNIPPET_LENGTH));
  return chars.slice(start, start + SNIPPET_LENGTH).join('');
}
