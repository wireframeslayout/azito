// What a conversation may not put into what its user reads: characters that change how a text looks or is read.
import { codePointName } from '@azito/shared';
import { hiddenCharacters } from '../wiki/hiddenChars';

/** Control characters other than the newline and the tab, and the marks that change the direction of writing. */
const CONTROL_OR_DIRECTION = /(?![\n\t])\p{Cc}|[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const BREAK = /[\n\t\u2028\u2029]/gu;

const namesOf = (text: string, characters: RegExp): string[] => (text.match(characters) ?? []).map(codePointName);

/** What may not be in a title or a choice: anything but one line of characters that can be seen. */
export function unplainInLine(text: string): string[] {
  return [...new Set([...namesOf(text, BREAK), ...hiddenCharacters(text).map(({ code }) => code)])];
}

/** What may not be in a longer text, which may have lines. */
export function unplainInText(text: string): string[] {
  return [...new Set(namesOf(text.replaceAll('\r\n', '\n'), CONTROL_OR_DIRECTION))];
}

export function isPlainPath(path: string): boolean {
  return namesOf(path, BREAK).length === 0 && unplainInText(path).length === 0;
}
