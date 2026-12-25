import { splitUnusual } from '../../lib/unusualCharacters';

/**
 * A text somebody is about to act on, as it really is: what cannot be seen, or changes the order it is read in, is shown as its code
 * in its place. Only the display differs from the value. `oneLine`: where line breaks and tabs would look like a space.
 */
export function VisibleText({ text, oneLine }: { text: string; oneLine?: boolean }) {
  return splitUnusual(text, oneLine).map((piece, index) => (piece.code
    ? <mark key={index} className="visible-text-code">{piece.code}</mark>
    : piece.text));
}
