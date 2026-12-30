/** Invisible characters, direction controls, other control characters and spaces that pass for an ordinary one. */
const UNUSUAL = /^(?:[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2800]|(?![\t\n])\p{Cc})$/u;

export interface TextPiece {
  text: string;
  /** The `U+XXXX` name of a character that cannot be told apart by eye. */
  code?: string;
}

const codeOf = (char: string) => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** A text cut around the characters `isMarked` picks, without changing any of them. */
export function splitAt(text: string, isMarked: (char: string) => boolean): TextPiece[] {
  const pieces: TextPiece[] = [];
  for (const char of text) {
    const last = pieces.at(-1);
    if (isMarked(char)) pieces.push({ text: char, code: codeOf(char) });
    else if (last && !last.code) last.text += char;
    else pieces.push({ text: char });
  }
  return pieces;
}

/** Cut around the characters the eye cannot tell. In a text shown on one line, a line break or a tab is one of them too. */
export function splitUnusual(text: string, oneLine = false): TextPiece[] {
  return splitAt(text, (char) => UNUSUAL.test(char) || (oneLine && (char === '\n' || char === '\t')));
}

/** For where only text can be given: each such character is replaced by its name. For display only. */
export function revealUnusual(text: string, oneLine = false): string {
  return splitUnusual(text, oneLine).map((piece) => (piece.code ? `⟨${piece.code}⟩` : piece.text)).join('');
}
