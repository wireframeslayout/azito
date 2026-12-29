// What a conversation may not put into what its user reads: characters that change how a text looks or is read.
import { hiddenCharacters } from '../wiki/hiddenChars';

/** Control characters other than the newline and the tab, and the marks that change the direction of writing. */
const CONTROL_OR_DIRECTION = /(?![\n\t])\p{Cc}|[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const BREAK = /[\n\t\u2028\u2029]/u;

/** A title or a choice: one line with nothing in it that cannot be seen. */
export function isPlainLine(text: string): boolean {
  return !BREAK.test(text) && hiddenCharacters(text).length === 0;
}

/** A longer text, which may have lines. */
export function isPlainText(text: string): boolean {
  return !CONTROL_OR_DIRECTION.test(text.replaceAll('\r\n', '\n'));
}

export function isPlainPath(path: string): boolean {
  return !BREAK.test(path) && isPlainText(path);
}
