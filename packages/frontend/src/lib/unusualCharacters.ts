/** Invisible characters, direction controls, other control characters and spaces that pass for an ordinary one. */
const UNUSUAL = /^(?:[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2800]|(?![\t\n])\p{Cc})$/u;

export interface TextPiece {
  text: string;
  /** The `U+XXXX` name of a character that cannot be told apart by eye. */
  code?: string;
}

/** A text cut around the characters the eye cannot tell, without changing any of them. */
export function splitUnusual(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  for (const char of text) {
    const last = pieces.at(-1);
    if (UNUSUAL.test(char)) pieces.push({ text: char, code: `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` });
    else if (last && !last.code) last.text += char;
    else pieces.push({ text: char });
  }
  return pieces;
}
